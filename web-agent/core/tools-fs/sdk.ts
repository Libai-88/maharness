/** tools-fs 对内统一的内核依赖面：新增文件只经此模块取 SDK，避免边界计数随拆分膨胀。 */
export {
  contractArtifactPath,
  resolveInSandbox,
  isProtectedWritePath,
  isDeniedReadPath,
  classifyPath,
  readTextSmart,
  matchesGlob,
  type ReadResult,
} from '../../kernel/core-sdk/content';
export { reviewPluginWrite } from '../../kernel/core-sdk/plugins';
