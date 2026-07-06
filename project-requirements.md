This is going to be a CLI tool which will be invoked like `npx mcp-bench --url=<http mcp URL>`
In the first iteration, we will only create the server and the frontend code.

# Server

Server should be an express server that can be used to serve react build artifacts. This should have in-memory session.
The react build should be a lib output which is sent by express by creatiing a html template instead of serving html file directly.


# Client

React App

This should be a simple react app with vite. 
It should show the URL of the connected server.


How MCP works - MCP servers can either be open (unauth) or behind OAuth.
IF the MCP server returns 401, we need to show a login button. If the MCP is open, we need to list multiple tools / prompts / resources it has.

There should be a way to execute these tools / prompts / resources.

Think of what postman is for http requests.

Write minimal code required with custom CSS. Try not to use external styling libs unless necessary.

