import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPersonaActive } from '../persona-activation';

describe('persona 激活条件', () => {
  it('未声明激活条件时始终注入', () => {
    assert.equal(isPersonaActive({}, { objective: '修一个 TypeScript 类型错误' }), true);
  });

  it('按可见工具名或前缀激活', () => {
    const persona = { activation: { tools: ['read_document_content'], toolPrefixes: ['mcp_'] } };
    assert.equal(isPersonaActive(persona, { activeTools: ['read_file', 'read_document_content'] }), true);
    assert.equal(isPersonaActive(persona, { activeTools: ['mcp_status'] }), true);
    assert.equal(isPersonaActive(persona, { activeTools: ['read_file'] }), false);
  });

  it('按任务目标关键词激活，大小写不敏感', () => {
    const persona = { activation: { keywords: ['PDF', 'MCP server'] } };
    assert.equal(isPersonaActive(persona, { objective: '帮我读一下这个 pdf' }), true);
    assert.equal(isPersonaActive(persona, { objective: '连接 mcp SERVER 查数据' }), true);
    assert.equal(isPersonaActive(persona, { objective: '修一个 TypeScript 类型错误' }), false);
  });

  it('没有运行上下文时保持旧行为，避免 UI/旧调用方误删规则', () => {
    const persona = { activation: { keywords: ['PDF'] } };
    assert.equal(isPersonaActive(persona), true);
  });

  it('core 专业规则按集中登记的 id 激活', () => {
    assert.equal(isPersonaActive({ id: 'document-rules' }, { objective: '读取这个 PDF' }), true);
    assert.equal(isPersonaActive({ id: 'document-rules' }, { objective: '修一个 TypeScript 类型错误' }), false);
    assert.equal(isPersonaActive({ id: 'vision-rules' }, { activeTools: ['analyze_image'] }), true);
  });

  it('功能型 persona 默认不注入，命中任务或工具后再注入', () => {
    const generic = { objective: '修一个 TypeScript 类型错误', activeTools: ['read_file', 'powershell_execute'] };

    assert.equal(isPersonaActive({ id: 'academic-routing' }, generic), false);
    assert.equal(isPersonaActive({ id: 'academic-routing' }, { objective: '帮我读这篇论文并核对参考文献' }), true);

    assert.equal(isPersonaActive({ id: 'self-extend-rules' }, generic), false);
    assert.equal(isPersonaActive({ id: 'self-extend-rules' }, { objective: '给项目做一个插件' }), true);
    assert.equal(isPersonaActive({ id: 'self-extend-rules' }, { activeTools: ['create_plugin'] }), true);

    assert.equal(isPersonaActive({ id: 'search-rules' }, generic), false);
    assert.equal(isPersonaActive({ id: 'search-rules' }, { activeTools: ['web_search'] }), true);

    assert.equal(isPersonaActive({ id: 'personal-items-rules' }, generic), false);
    assert.equal(isPersonaActive({ id: 'personal-items-rules' }, { objective: '帮我记一下明天的安排' }), true);
    assert.equal(isPersonaActive({ id: 'personal-items-rules' }, { activeTools: ['item_add'] }), true);

    assert.equal(isPersonaActive({ id: 'subagent-rules' }, generic), false);
    assert.equal(isPersonaActive({ id: 'subagent-rules' }, { activeTools: ['run_subagent'] }), true);

    assert.equal(isPersonaActive({ id: 'todo-rules' }, generic), false);
    assert.equal(isPersonaActive({ id: 'todo-rules' }, { activeTools: ['todo_add'] }), true);

    assert.equal(isPersonaActive({ id: 'workbench-rules' }, generic), false);
    assert.equal(isPersonaActive({ id: 'workbench-rules' }, { objective: '打开工作台看今天的安排' }), true);
    assert.equal(isPersonaActive({ id: 'workbench-rules' }, { activeTools: ['item_list'] }), true);
  });
});
