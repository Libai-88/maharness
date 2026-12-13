/** server 侧唯一入口：SSE 与诊断只通过本适配器使用 core 的控制序列清洗。 */
export { stripTerminalControls } from '../../../core/terminal-controls';
