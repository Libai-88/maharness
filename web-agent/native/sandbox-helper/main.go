//go:build windows

// sandbox-helper 是 maharness 在 Windows 上的极简原生 OS 沙箱执行器（零第三方 Go 依赖、零 CGO）。
// 职责严格限定：创建 Job Object（KILL_ON_JOB_CLOSE 与硬限额）、按白名单构造环境块并强制剥离密钥、
// 挂起创建目标进程并应用低完整性令牌（L2）与可写目录 Low MIC 标签（退出精确恢复原 DACL/标签）、
// stdio 句柄直传（零内部管道拷贝开销）、监视父进程存活（宿主崩溃即回收整棵进程树）并回报退出码与峰值内存。
package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

type Spec struct {
	Command               string            `json:"Command"`
	Args                  []string          `json:"Args"`
	Cwd                   string            `json:"Cwd"`
	Env                   map[string]string `json:"Env"`
	AllowSecretEnv        bool              `json:"AllowSecretEnv"`
	AllowEnvKeys          []string          `json:"AllowEnvKeys"`
	MaxJobMemoryBytes     uint64            `json:"MaxJobMemoryBytes"`
	MaxProcessMemoryBytes uint64            `json:"MaxProcessMemoryBytes"`
	MaxActiveProcesses    uint32            `json:"MaxActiveProcesses"`
	MaxCpuTimeMs          uint64            `json:"MaxCpuTimeMs"`
	CpuRatePercent        uint32            `json:"CpuRatePercent"`
	LowIntegrity          bool              `json:"LowIntegrity"`
	WritableDirs          []string          `json:"WritableDirs"`
	ParentPid             int               `json:"ParentPid"`
	ReadyFile             string            `json:"ReadyFile"`
	StatusFile            string            `json:"StatusFile"`
}

type Status struct {
	Ok                  bool   `json:"ok"`
	Pid                 uint32 `json:"pid,omitempty"`
	Error               string `json:"error,omitempty"`
	LowIntegrityApplied bool   `json:"lowIntegrityApplied"`
	JobAssigned         bool   `json:"jobAssigned"`
	ExitCode            int    `json:"exitCode"`
	SetupElapsedUs      int64  `json:"setupElapsedUs"`
	PeakJobMemoryBytes  uint64 `json:"peakJobMemoryBytes,omitempty"`
	JobActiveAtEnd      uint32 `json:"jobActiveAtEnd,omitempty"`
}

func isSensitiveEnvKey(key string, allowMap map[string]bool) bool {
	u := strings.ToUpper(key)
	if allowMap[u] {
		return false
	}
	switch u {
	case "KEY", "TOKEN", "SECRET", "PASSWORD", "CREDENTIAL", "CREDENTIALS", "AUTH", "COOKIE":
		return true
	}
	suffixes := []string{"_KEY", "_API_KEY", "_TOKEN", "_SECRET", "_PASSWORD", "_CREDENTIAL", "_CREDENTIALS", "_PRIVATE_KEY", "_ACCESS_KEY", "_AUTH_TOKEN"}
	for _, s := range suffixes {
		if strings.HasSuffix(u, s) {
			return true
		}
	}
	return strings.Contains(u, "API_KEY") || strings.Contains(u, "PRIVATE_KEY")
}

func buildEnvBlock(env map[string]string, allowSecret bool, allowKeys []string) []uint16 {
	allowMap := make(map[string]bool, len(allowKeys))
	for _, k := range allowKeys {
		allowMap[strings.ToUpper(k)] = true
	}
	clean := make(map[string]string, len(env))
	for k, v := range env {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, '\x00') {
			continue
		}
		if !allowSecret && isSensitiveEnvKey(k, allowMap) {
			continue
		}
		clean[k] = v
	}
	// 兜底补齐 Windows 进程启动必需系统变量（大小写不敏感去重，绝不补密钥）
	sysKeys := map[string]bool{}
	for k := range clean {
		sysKeys[strings.ToUpper(k)] = true
	}
	for _, kv := range os.Environ() {
		eq := strings.IndexByte(kv, '=')
		if eq <= 0 {
			continue
		}
		k, v := kv[:eq], kv[eq+1:]
		uk := strings.ToUpper(k)
		if sysKeys[uk] {
			continue
		}
		switch uk {
		case "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP":
			clean[k] = v
			sysKeys[uk] = true
		}
	}
	keys := make([]string, 0, len(clean))
	for k := range clean {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return strings.ToUpper(keys[i]) < strings.ToUpper(keys[j]) })
	u16 := make([]uint16, 0, len(keys)*16+2)
	for _, k := range keys {
		part, _ := syscall.UTF16FromString(k + "=" + clean[k])
		u16 = append(u16, part...)
	}
	u16 = append(u16, 0)
	return u16
}

func closeHandle(h uintptr) {
	if h != 0 {
		call1(procCloseHandle, h)
	}
}

func createJob(spec *Spec) (uintptr, error) {
	hJob := call2(procCreateJobObjectW, 0, 0)
	if hJob == 0 {
		return 0, fmt.Errorf("CreateJobObject failed")
	}
	call3(procSetHandleInformation, hJob, handleFlagInherit, 0)
	flags := uint32(jobLimitKillOnJobClose | jobLimitDieOnUnhandled)
	var info jobExtendedLimitInformation
	if spec.MaxJobMemoryBytes > 0 {
		flags |= jobLimitJobMemory
		info.JobMemoryLimit = uintptr(spec.MaxJobMemoryBytes)
	}
	if spec.MaxProcessMemoryBytes > 0 {
		flags |= jobLimitProcessMemory
		info.ProcessMemoryLimit = uintptr(spec.MaxProcessMemoryBytes)
	}
	if spec.MaxActiveProcesses > 0 {
		flags |= jobLimitActiveProcess
		info.BasicLimitInformation.ActiveProcessLimit = spec.MaxActiveProcesses
	}
	if spec.MaxCpuTimeMs > 0 {
		flags |= jobLimitProcessTime
		info.BasicLimitInformation.PerProcessUserTimeLimit = int64(spec.MaxCpuTimeMs) * 10000
	}
	info.BasicLimitInformation.LimitFlags = flags
	if call4(procSetInformationJobObject, hJob, jobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info)) == 0 {
		closeHandle(hJob)
		return 0, fmt.Errorf("SetInformationJobObject failed")
	}
	if spec.CpuRatePercent > 0 && spec.CpuRatePercent <= 100 {
		cpu := jobCpuRateControlInformation{ControlFlags: jobCpuRateControlEnable | jobCpuRateControlHardCap, CpuRate: spec.CpuRatePercent * 100}
		call4(procSetInformationJobObject, hJob, jobObjectCpuRateControlInformation, uintptr(unsafe.Pointer(&cpu)), unsafe.Sizeof(cpu))
	}
	return hJob, nil
}

func setTokenLowIntegrity(procHandle uintptr) error {
	var token uintptr
	if call3(procOpenProcessToken, procHandle, tokenAdjustDefault|tokenQuery, uintptr(unsafe.Pointer(&token))) == 0 {
		return fmt.Errorf("OpenProcessToken failed")
	}
	defer closeHandle(token)
	sidStr, _ := syscall.UTF16PtrFromString("S-1-16-4096")
	var sidPtr uintptr
	if call2(procConvertStringSidToSidW, uintptr(unsafe.Pointer(sidStr)), uintptr(unsafe.Pointer(&sidPtr))) == 0 {
		return fmt.Errorf("ConvertStringSidToSid(Low) failed")
	}
	defer call1(procLocalFree, sidPtr)
	label := tokenMandatoryLabel{Sid: sidPtr, Attributes: seGroupIntegrity}
	if call4(procSetTokenInformation, token, tokenIntegrityLevel, uintptr(unsafe.Pointer(&label)), unsafe.Sizeof(label)) == 0 {
		return fmt.Errorf("SetTokenInformation(LowIntegrity) failed")
	}
	return nil
}

func currentUserSidCopy() ([]byte, uintptr, error) {
	hProc := call0(procGetCurrentProcess)
	var token uintptr
	if call3(procOpenProcessToken, hProc, tokenQuery, uintptr(unsafe.Pointer(&token))) == 0 {
		return nil, 0, fmt.Errorf("OpenProcessToken for user sid failed")
	}
	defer closeHandle(token)
	var need uint32
	call5(procGetTokenInformation, token, 1, 0, 0, uintptr(unsafe.Pointer(&need)))
	if need == 0 {
		return nil, 0, fmt.Errorf("GetTokenInformation size failed")
	}
	buf := make([]byte, need)
	if call5(procGetTokenInformation, token, 1, uintptr(unsafe.Pointer(&buf[0])), uintptr(need), uintptr(unsafe.Pointer(&need))) == 0 {
		return nil, 0, fmt.Errorf("GetTokenInformation failed")
	}
	// TOKEN_USER 首字段为 SidAndAttributes.Sid（x64 偏移 0 的 8 字节指针值）。
	var sidPtr uintptr
	copy(unsafe.Slice((*byte)(unsafe.Pointer(&sidPtr)), 8), buf[:8])
	sidLen := call1(procGetLengthSid, sidPtr)
	if sidLen == 0 || sidLen > uintptr(need) {
		return nil, 0, fmt.Errorf("GetLengthSid invalid: %d", sidLen)
	}
	sidBuf := make([]byte, sidLen)
	if call3(procCopySid, sidLen, uintptr(unsafe.Pointer(&sidBuf[0])), sidPtr) == 0 {
		return nil, 0, fmt.Errorf("CopySid failed")
	}
	return sidBuf, uintptr(unsafe.Pointer(&sidBuf[0])), nil
}

func getNamedSddl(pathPtr *uint16, secInfo uint32) (string, bool, error) {
	var dacl, sacl, sd uintptr
	rc := call8(procGetNamedSecurityInfoW, uintptr(unsafe.Pointer(pathPtr)), seFileObject, uintptr(secInfo), 0, 0, uintptr(unsafe.Pointer(&dacl)), uintptr(unsafe.Pointer(&sacl)), uintptr(unsafe.Pointer(&sd)))
	if rc != 0 {
		return "", false, fmt.Errorf("GetNamedSecurityInfo(%d) failed: win32=%d", secInfo, rc)
	}
	if sd != 0 {
		defer call1(procLocalFree, sd)
	}
	acl := dacl
	hasAcl := dacl != 0
	if secInfo == labelSecurityInformation {
		acl = sacl
		hasAcl = sacl != 0
	}
	if acl == 0 {
		return "", hasAcl, nil
	}
	var outStr *uint16
	call5(procConvertSecurityDescriptorToStringSecurityDescriptorW, sd, 1, uintptr(secInfo), uintptr(unsafe.Pointer(&outStr)), 0)
	if outStr == nil {
		return "", hasAcl, nil
	}
	defer call1(procLocalFree, uintptr(unsafe.Pointer(outStr)))
	s := syscall.UTF16ToString(unsafe.Slice(outStr, utf16PtrLen(uintptr(unsafe.Pointer(outStr)))))
	return s, hasAcl, nil
}

// setNamedLabelAcl 精确 7 参调用 SetNamedSecurityInfoW：hObject, type, info, owner, group, dacl, sacl。
func setNamedLabelAcl(pathPtr *uint16, acl uintptr) uint32 {
	r, _, _ := procSetNamedSecurityInfoW.Call(uintptr(unsafe.Pointer(pathPtr)), seFileObject, labelSecurityInformation, 0, 0, 0, acl)
	return uint32(r)
}

func setNamedDaclAcl(pathPtr *uint16, acl uintptr) uint32 {
	r, _, _ := procSetNamedSecurityInfoW.Call(uintptr(unsafe.Pointer(pathPtr)), seFileObject, daclSecurityInformation, 0, 0, acl, 0)
	return uint32(r)
}

func grantCurrentUserDacl(pathPtr *uint16, userSidPtr uintptr) error {
	var dacl, sd uintptr
	call8(procGetNamedSecurityInfoW, uintptr(unsafe.Pointer(pathPtr)), seFileObject, daclSecurityInformation, 0, 0, uintptr(unsafe.Pointer(&dacl)), 0, uintptr(unsafe.Pointer(&sd)))
	if sd != 0 {
		defer call1(procLocalFree, sd)
	}
	ea := explicitAccessW{
		GrfAccessPermissions: 0x10000000, // GENERIC_ALL
		GrfAccessMode:        1,          // GRANT_ACCESS
		GrfInheritance:       3,          // SUB_CONTAINERS_AND_OBJECTS_INHERIT
		Trustee: trusteeW{TrusteeForm: 0, TrusteeType: 1, PtstrName: userSidPtr},
	}
	var newAcl uintptr
	if r := call4(procSetEntriesInAclW, 1, uintptr(unsafe.Pointer(&ea)), dacl, uintptr(unsafe.Pointer(&newAcl))); r != 0 {
		return fmt.Errorf("SetEntriesInAclW failed: %d", r)
	}
	defer func() {
		if newAcl != 0 {
			call1(procLocalFree, newAcl)
		}
	}()
	if rc := setNamedDaclAcl(pathPtr, newAcl); rc != 0 {
		return fmt.Errorf("SetNamedSecurityInfo(DACL) failed: %d", rc)
	}
	return nil
}

func setDaclFromSddl(pathPtr *uint16, sddl string) {
	var acl uintptr
	if sddl != "" {
		var sd uintptr
		pStr, _ := syscall.UTF16PtrFromString(sddl)
		if call4(procConvertStringSecurityDescriptorToSecurityDescriptorW, uintptr(unsafe.Pointer(pStr)), 1, uintptr(unsafe.Pointer(&sd)), 0) != 0 {
			acl = getDaclPtr(sd)
			setNamedDaclAcl(pathPtr, acl)
			call1(procLocalFree, sd)
			return
		}
	}
	setNamedDaclAcl(pathPtr, 0)
}

func setLabelFromSddl(pathPtr *uint16, sddl string) {
	if sddl != "" {
		var sd uintptr
		pStr, _ := syscall.UTF16PtrFromString(sddl)
		if call4(procConvertStringSecurityDescriptorToSecurityDescriptorW, uintptr(unsafe.Pointer(pStr)), 1, uintptr(unsafe.Pointer(&sd)), 0) != 0 {
			setNamedLabelAcl(pathPtr, getLabelAclPtr(sd))
			call1(procLocalFree, sd)
			return
		}
	}
	setNamedLabelAcl(pathPtr, 0)
}

func applyWritableLabels(dirs []string) (func(), error) {
	type savedItem struct {
		path      string
		origDacl  string
		origLabel string
		hadLabel  bool
	}
	userSidBuf, userSidPtr, err := currentUserSidCopy()
	if err != nil {
		return nil, err
	}
	sdPtrType, _ := syscall.UTF16PtrFromString("S:(ML;;NW;;;LW)")
	var newSd uintptr
	if call4(procConvertStringSecurityDescriptorToSecurityDescriptorW, uintptr(unsafe.Pointer(sdPtrType)), 1, uintptr(unsafe.Pointer(&newSd)), 0) == 0 {
		return nil, fmt.Errorf("convert label SDDL failed")
	}
	newAcl := getLabelAclPtr(newSd)
	var items []savedItem
	restore := func() {
		for _, it := range items {
			pPtr, _ := syscall.UTF16PtrFromString(it.path)
			// 先恢复标签（此时尚保留 WRITE_DAC），再恢复 DACL
			if it.hadLabel {
				setLabelFromSddl(pPtr, it.origLabel)
			} else {
				setLabelFromSddl(pPtr, "")
			}
			setDaclFromSddl(pPtr, it.origDacl)
		}
		call1(procLocalFree, newSd)
		runtimeKeepAlive(userSidBuf)
	}
	for _, dir := range dirs {
		pPtr, _ := syscall.UTF16PtrFromString(dir)
		origDacl, _, err := getNamedSddl(pPtr, daclSecurityInformation)
		if err != nil {
			restore()
			return nil, err
		}
		origLabel, hadLabel, err := getNamedSddl(pPtr, labelSecurityInformation)
		if err != nil {
			restore()
			return nil, err
		}
		items = append(items, savedItem{path: dir, origDacl: origDacl, origLabel: origLabel, hadLabel: hadLabel})
		if err := grantCurrentUserDacl(pPtr, userSidPtr); err != nil {
			restore()
			return nil, fmt.Errorf("grant dacl %s: %w", dir, err)
		}
		if rc := setNamedLabelAcl(pPtr, newAcl); rc != 0 {
			restore()
			return nil, fmt.Errorf("SetNamedSecurityInfo(LABEL %s) failed: win32=%d", dir, rc)
		}
	}
	return restore, nil
}

func runtimeKeepAlive(_ any) {}

func writeJsonFile(path string, v any) {
	if path == "" {
		return
	}
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	_ = os.WriteFile(path, b, 0o600)
}

func startParentWatchdog(parentPid int, hJob uintptr, onParentGone func()) {
	pid := parentPid
	if pid <= 0 {
		pid = os.Getppid()
	}
	if pid <= 0 {
		return
	}
	hProc := call3(procOpenProcess, synchronize, 0, uintptr(uint32(pid)))
	if hProc == 0 {
		return
	}
	go func() {
		r := call2(procWaitForSingleObject, hProc, infinite)
		closeHandle(hProc)
		if r == 0 { // WAIT_OBJECT_0：父进程已退出
			call2(procTerminateJobObject, hJob, 137)
			if onParentGone != nil {
				onParentGone()
			}
			os.Exit(137)
		}
	}()
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println("maharness-sandbox-helper 1.0.0")
		return
	}
	started := time.Now()
	raw, err := base64.StdEncoding.DecodeString(os.Getenv("MH_SANDBOX_SPEC_B64"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "MH_SANDBOX_SPEC_B64 invalid base64")
		os.Exit(124)
	}
	var spec Spec
	if err := json.Unmarshal(raw, &spec); err != nil || spec.Command == "" {
		fmt.Fprintln(os.Stderr, "invalid spec json or missing Command")
		os.Exit(124)
	}
	if spec.MaxJobMemoryBytes == 0 && spec.MaxActiveProcesses == 0 && !spec.LowIntegrity {
		spec.MaxJobMemoryBytes = 1024 * 1024 * 1024
		spec.MaxActiveProcesses = 64
		spec.MaxCpuTimeMs = 120_000
	}
	restoreFn := func() {}
	var restoreOnce sync.Once
	if spec.LowIntegrity && len(spec.WritableDirs) > 0 {
		rfn, err := applyWritableLabels(spec.WritableDirs)
		if err != nil {
			fmt.Fprintln(os.Stderr, err.Error())
			os.Exit(125)
		}
		restoreFn = rfn
	}
	restoreAll := func() { restoreOnce.Do(restoreFn) }
	defer restoreAll()

	hJob, err := createJob(&spec)
	if err != nil {
		restoreAll()
		fmt.Fprintln(os.Stderr, err.Error())
		os.Exit(125)
	}
	defer closeHandle(hJob)
	startParentWatchdog(spec.ParentPid, hJob, restoreAll)

	// stdio 直传：直接继承 Node 传给 helper 的 stdin/stdout/stderr 管道句柄，零内部管道与 io.Copy 开销。
	hStdin := os.Stdin.Fd()
	hStdout := os.Stdout.Fd()
	hStderr := os.Stderr.Fd()
	call3(procSetHandleInformation, hStdin, handleFlagInherit, handleFlagInherit)
	call3(procSetHandleInformation, hStdout, handleFlagInherit, handleFlagInherit)
	call3(procSetHandleInformation, hStderr, handleFlagInherit, handleFlagInherit)

	envBlock := buildEnvBlock(spec.Env, spec.AllowSecretEnv, spec.AllowEnvKeys)
	resolvedCmd := spec.Command
	if !strings.ContainsAny(resolvedCmd, `\/`) {
		if lp, lerr := exec.LookPath(resolvedCmd); lerr == nil {
			resolvedCmd = lp
		}
	}
	cmdLine := syscall.EscapeArg(resolvedCmd)
	for _, a := range spec.Args {
		cmdLine += " " + syscall.EscapeArg(a)
	}
	cmdLineBuf, _ := syscall.UTF16FromString(cmdLine)
	cmdPathPtr, _ := syscall.UTF16PtrFromString(resolvedCmd)
	var cwdPtr *uint16
	if spec.Cwd != "" {
		cwdPtr, _ = syscall.UTF16PtrFromString(spec.Cwd)
	}
	si := startupInfo{Cb: uint32(unsafe.Sizeof(startupInfo{})), DwFlags: startfUseStdHandles, HStdInput: hStdin, HStdOutput: hStdout, HStdError: hStderr}
	pi := processInformation{}
	ret, _, ce := procCreateProcessW.Call(
		uintptr(unsafe.Pointer(cmdPathPtr)),
		uintptr(unsafe.Pointer(&cmdLineBuf[0])),
		0, 0, 1, createSuspended|createUnicodeEnvironment|createNoWindow,
		uintptr(unsafe.Pointer(&envBlock[0])),
		uintptr(unsafe.Pointer(cwdPtr)),
		uintptr(unsafe.Pointer(&si)),
		uintptr(unsafe.Pointer(&pi)),
	)
	if ret == 0 {
		code := uint32(0)
		if errno, ok := ce.(syscall.Errno); ok {
			code = uint32(errno)
		}
		restoreAll()
		fmt.Fprintf(os.Stderr, "CreateProcess failed: win32=%d\n", code)
		os.Exit(126)
	}
	defer closeHandle(pi.HProcess)
	defer closeHandle(pi.HThread)

	assigned := call2(procAssignProcessToJobObject, hJob, pi.HProcess)
	status := Status{Ok: true, Pid: pi.ProcessId, JobAssigned: assigned != 0, ExitCode: -1, SetupElapsedUs: time.Since(started).Microseconds()}
	if assigned == 0 {
		call2(procTerminateProcess, pi.HProcess, 125)
		restoreAll()
		writeJsonFile(spec.StatusFile, status)
		fmt.Fprintln(os.Stderr, "AssignProcessToJobObject failed (fail-closed)")
		os.Exit(125)
	}
	if spec.LowIntegrity {
		if err := setTokenLowIntegrity(pi.HProcess); err != nil {
			call2(procTerminateProcess, pi.HProcess, 125)
			restoreAll()
			writeJsonFile(spec.StatusFile, status)
			fmt.Fprintln(os.Stderr, "low integrity token setup failed (fail-closed): "+err.Error())
			os.Exit(125)
		}
		status.LowIntegrityApplied = true
	}
	status.SetupElapsedUs = time.Since(started).Microseconds()
	call1(procResumeThread, pi.HThread)
	writeJsonFile(spec.ReadyFile, status)

	call2(procWaitForSingleObject, pi.HProcess, infinite)
	var exitCode uint32
	call2(procGetExitCodeProcess, pi.HProcess, uintptr(unsafe.Pointer(&exitCode)))



	var ext jobExtendedLimitInformation
	if call4(procQueryInformationJobObject, hJob, jobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&ext)), unsafe.Sizeof(ext)) != 0 {
		status.PeakJobMemoryBytes = uint64(ext.PeakJobMemoryUsed)
	}
	var acc jobBasicAndIoAccountingInformation
	if call4(procQueryInformationJobObject, hJob, jobObjectBasicAndIoAccountingInfo, uintptr(unsafe.Pointer(&acc)), unsafe.Sizeof(acc)) != 0 {
		status.JobActiveAtEnd = acc.AccountingInformation.ActiveProcesses
	}
	status.ExitCode = int(int32(exitCode))
	status.Ok = exitCode == 0
	writeJsonFile(spec.StatusFile, status)

	restoreAll()
	closeHandle(hJob) // 关闭 Job 最后一个句柄 → KILL_ON_JOB_CLOSE 清理 Job 内残留后台进程
	os.Exit(int(int32(exitCode)))
}


