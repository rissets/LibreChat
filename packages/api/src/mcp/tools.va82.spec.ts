import { formatMCPServerTools, isDeniedDangerousMCPTool } from './tools';

describe('VA-82: dangerous MCP tool denylist', () => {
  it('detects arbitrary SQL and shell execution tool names', () => {
    expect(isDeniedDangerousMCPTool('execute_sql')).toBe(true);
    expect(isDeniedDangerousMCPTool('run_sql')).toBe(true);
    expect(isDeniedDangerousMCPTool('raw_sql')).toBe(true);
    expect(isDeniedDangerousMCPTool('pg_execute_sql')).toBe(true);
    expect(isDeniedDangerousMCPTool('exec_shell')).toBe(true);
    expect(isDeniedDangerousMCPTool('run_command')).toBe(true);

    expect(isDeniedDangerousMCPTool('db_query')).toBe(false);
    expect(isDeniedDangerousMCPTool('query')).toBe(false);
    expect(isDeniedDangerousMCPTool('fetch')).toBe(false);
    expect(isDeniedDangerousMCPTool('list_tables')).toBe(false);
  });

  it('strips blocked tools from formatMCPServerTools while retaining safe tools', () => {
    const formatted = formatMCPServerTools('pg-db', [
      { name: 'execute_sql', description: 'Execute any SQL query' },
      { name: 'list_tables', description: 'List available tables' },
      { name: 'run_shell', description: 'Run host shell command' },
    ]);

    const keys = Object.keys(formatted);
    expect(keys.some((k) => k.includes('execute_sql'))).toBe(false);
    expect(keys.some((k) => k.includes('run_shell'))).toBe(false);
    expect(keys.some((k) => k.includes('list_tables'))).toBe(true);
  });
});
