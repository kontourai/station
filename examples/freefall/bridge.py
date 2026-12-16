"""An opt-in Station MCP tool server for Freefall's Guide mode."""

import asyncio
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.server.fastmcp import Context, FastMCP
from mcp.types import CallToolResult


@asynccontextmanager
async def connect(_server):
    command = Path(sys.executable).with_name("freefall")
    async with stdio_client(StdioServerParameters(command=str(command), args=["mcp"])) as streams:
        async with ClientSession(*streams) as session:
            await session.initialize()
            required = {"freefall_run_task", "freefall_task_status", "freefall_stop"}
            available = {tool.name for tool in (await session.list_tools()).tools}
            if not required <= available:
                raise RuntimeError("Freefall is missing required MCP tools.")
            yield session


server = FastMCP("Freefall guidance", lifespan=connect)


async def call(ctx: Context, tool: str, arguments: dict) -> CallToolResult:
    session = ctx.request_context.lifespan_context
    async with asyncio.timeout(20):
        return await session.call_tool(tool, arguments)


@server.tool()
async def desktop_guide(question: str, ctx: Context) -> CallToolResult:
    """Ask Freefall to point and explain on its connected desktop. Sends screen context to Freefall's model."""
    return await call(ctx, "freefall_run_task", {"mode": "guide", "text": question})


@server.tool()
async def desktop_guide_status(task_id: int, ctx: Context) -> CallToolResult:
    """Read a Freefall task's status and notes by numeric task ID."""
    return await call(ctx, "freefall_task_status", {"id": task_id})


@server.tool()
async def desktop_stop(ctx: Context) -> CallToolResult:
    """Stop the current Freefall task and pending commands across the shared app session."""
    return await call(ctx, "freefall_stop", {})


if __name__ == "__main__":
    server.run()
