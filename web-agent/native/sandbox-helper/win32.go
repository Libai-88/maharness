//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

const (
	jobObjectExtendedLimitInformation  = 9
	jobObjectCpuRateControlInformation = 15
	jobObjectBasicAndIoAccountingInfo  = 8
	tokenIntegrityLevel                = 25
	seGroupIntegrity                   = 0x20
	seFileObject                       = 1
	daclSecurityInformation            = 0x4
	labelSecurityInformation           = 0x10
	tokenAdjustDefault                 = 0x0080
	tokenQuery                         = 0x0008
	startfUseStdHandles                = 0x100
	createSuspended                    = 0x00000004
	createUnicodeEnvironment           = 0x00000400
	createNoWindow                     = 0x08000000
	handleFlagInherit                  = 0x1
	infinite                           = 0xffffffff
	synchronize                        = 0x00100000

	jobLimitProcessTime       = 0x00000002
	jobLimitActiveProcess     = 0x00000008
	jobLimitProcessMemory     = 0x00000100
	jobLimitJobMemory         = 0x00000200
	jobLimitDieOnUnhandled    = 0x00000400
	jobLimitKillOnJobClose    = 0x00002000
	jobCpuRateControlEnable   = 0x1
	jobCpuRateControlHardCap  = 0x4
)

var (
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	advapi32 = syscall.NewLazyDLL("advapi32.dll")

	procCreateJobObjectW          = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject   = kernel32.NewProc("SetInformationJobObject")
	procQueryInformationJobObject = kernel32.NewProc("QueryInformationJobObject")
	procAssignProcessToJobObject  = kernel32.NewProc("AssignProcessToJobObject")
	procTerminateJobObject        = kernel32.NewProc("TerminateJobObject")
	procCreatePipe                = kernel32.NewProc("CreatePipe")
	procSetHandleInformation      = kernel32.NewProc("SetHandleInformation")
	procCloseHandle               = kernel32.NewProc("CloseHandle")
	procCreateProcessW            = kernel32.NewProc("CreateProcessW")
	procResumeThread              = kernel32.NewProc("ResumeThread")
	procWaitForSingleObject       = kernel32.NewProc("WaitForSingleObject")
	procGetExitCodeProcess        = kernel32.NewProc("GetExitCodeProcess")
	procOpenProcess               = kernel32.NewProc("OpenProcess")
	procTerminateProcess          = kernel32.NewProc("TerminateProcess")
	procLocalFree                 = kernel32.NewProc("LocalFree")
	procLstrlenW                  = kernel32.NewProc("lstrlenW")
	procGetCurrentProcess         = kernel32.NewProc("GetCurrentProcess")

	procOpenProcessToken                                     = advapi32.NewProc("OpenProcessToken")
	procGetTokenInformation                                  = advapi32.NewProc("GetTokenInformation")
	procSetTokenInformation                                  = advapi32.NewProc("SetTokenInformation")
	procConvertStringSidToSidW                               = advapi32.NewProc("ConvertStringSidToSidW")
	procConvertStringSecurityDescriptorToSecurityDescriptorW = advapi32.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
	procConvertSecurityDescriptorToStringSecurityDescriptorW = advapi32.NewProc("ConvertSecurityDescriptorToStringSecurityDescriptorW")
	procGetSecurityDescriptorSacl                            = advapi32.NewProc("GetSecurityDescriptorSacl")
	procGetSecurityDescriptorDacl                            = advapi32.NewProc("GetSecurityDescriptorDacl")
	procGetLengthSid                                        = advapi32.NewProc("GetLengthSid")
	procCopySid                                             = advapi32.NewProc("CopySid")
	procGetNamedSecurityInfoW                                = advapi32.NewProc("GetNamedSecurityInfoW")
	procSetNamedSecurityInfoW                                = advapi32.NewProc("SetNamedSecurityInfoW")
	procSetEntriesInAclW                                     = advapi32.NewProc("SetEntriesInAclW")
)

type securityAttributes struct {
	Length             uint32
	SecurityDescriptor uintptr
	InheritHandle      uint32
}

type jobBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobExtendedLimitInformation struct {
	BasicLimitInformation jobBasicLimitInformation
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

type jobBasicAccountingInformation struct {
	TotalUserTime             int64
	TotalKernelTime           int64
	ThisPeriodTotalUserTime   int64
	ThisPeriodTotalKernelTime int64
	TotalPageFaultCount       uint32
	TotalProcesses            uint32
	ActiveProcesses           uint32
	TotalTerminatedProcesses  uint32
}

type jobBasicAndIoAccountingInformation struct {
	AccountingInformation jobBasicAccountingInformation
	IoInfo                ioCounters
}

type jobCpuRateControlInformation struct {
	ControlFlags uint32
	CpuRate      uint32
}

type tokenMandatoryLabel struct {
	Sid        uintptr
	Attributes uint32
}

type trusteeW struct {
	PmultipleTrustee         uintptr
	MultipleTrusteeOperation uint32
	TrusteeForm              uint32
	TrusteeType              uint32
	PtstrName                uintptr
}

type explicitAccessW struct {
	GrfAccessPermissions uint32
	GrfAccessMode        uint32
	GrfInheritance       uint32
	Trustee              trusteeW
}

type startupInfo struct {
	Cb              uint32
	LpReserved      uintptr
	LpDesktop       uintptr
	LpTitle         uintptr
	DwX             uint32
	DwY             uint32
	DwXSize         uint32
	DwYSize         uint32
	DwXCountChars   uint32
	DwYCountChars   uint32
	DwFillAttribute uint32
	DwFlags         uint32
	WShowWindow     uint16
	LpReserved2     uintptr
	CbReserved2     uint32
	HStdInput       uintptr
	HStdOutput      uintptr
	HStdError       uintptr
}

type processInformation struct {
	HProcess  uintptr
	HThread   uintptr
	ProcessId uint32
	ThreadId  uint32
}

func call0(p *syscall.LazyProc) uintptr { r, _, _ := p.Call(); return r }
func call1(p *syscall.LazyProc, a1 uintptr) uintptr { r, _, _ := p.Call(a1); return r }
func call2(p *syscall.LazyProc, a1, a2 uintptr) uintptr { r, _, _ := p.Call(a1, a2); return r }
func call3(p *syscall.LazyProc, a1, a2, a3 uintptr) uintptr { r, _, _ := p.Call(a1, a2, a3); return r }
func call4(p *syscall.LazyProc, a1, a2, a3, a4 uintptr) uintptr {
	r, _, _ := p.Call(a1, a2, a3, a4)
	return r
}
func call5(p *syscall.LazyProc, a1, a2, a3, a4, a5 uintptr) uintptr {
	r, _, _ := p.Call(a1, a2, a3, a4, a5)
	return r
}
func call7(p *syscall.LazyProc, a1, a2, a3, a4, a5, a6, a7 uintptr) uintptr {
	r, _, _ := p.Call(a1, a2, a3, a4, a5, a6, a7)
	return r
}
func call8(p *syscall.LazyProc, a1, a2, a3, a4, a5, a6, a7, a8 uintptr) uintptr {
	r, _, _ := p.Call(a1, a2, a3, a4, a5, a6, a7, a8)
	return r
}

func utf16PtrLen(p uintptr) int { return int(call1(procLstrlenW, p)) }

func getLabelAclPtr(sd uintptr) uintptr {
	if sd == 0 {
		return 0
	}
	var present, defaulted uint32
	var aclPtr uintptr
	if call4(procGetSecurityDescriptorSacl, sd, uintptr(unsafe.Pointer(&present)), uintptr(unsafe.Pointer(&aclPtr)), uintptr(unsafe.Pointer(&defaulted))) == 0 || present == 0 {
		return 0
	}
	return aclPtr
}

func getDaclPtr(sd uintptr) uintptr {
	if sd == 0 {
		return 0
	}
	var present, defaulted uint32
	var aclPtr uintptr
	if call4(procGetSecurityDescriptorDacl, sd, uintptr(unsafe.Pointer(&present)), uintptr(unsafe.Pointer(&aclPtr)), uintptr(unsafe.Pointer(&defaulted))) == 0 || present == 0 {
		return 0
	}
	return aclPtr
}

