#!/usr/bin/env node
// `netlens` starts the inspector; `netlens mcp` is a stdio MCP server that lets an AI assistant read the capture
if (process.argv[2] === 'mcp') await import('../src/mcp.js');
else await import('../src/server.js');
