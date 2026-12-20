"""Use the installed Freefall stdio server with a synthetic connected app."""

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class BridgeTest(unittest.IsolatedAsyncioTestCase):
    async def test_guide_only(self):
        calls = []

        async def handle(reader, writer):
            request = json.loads(await reader.readline())
            calls.append(request)
            value = {"task_id": 5, "state": "active"}
            writer.write(json.dumps({"value": value}).encode() + b"\n")
            await writer.drain()
            writer.close()

        with tempfile.TemporaryDirectory(dir="/tmp" if sys.platform == "darwin" else None) as home:
            private = Path(home, ".freefall")
            private.mkdir(mode=0o700)
            params = StdioServerParameters(
                command=sys.executable,
                args=[str(Path(__file__).with_name("bridge.py"))],
                env={"HOME": home},
            )
            async with (
                await asyncio.start_unix_server(handle, path=private / "control-8765.sock"),
                stdio_client(params) as streams,
                ClientSession(*streams) as session,
            ):
                await session.initialize()
                names = {tool.name for tool in (await session.list_tools()).tools}
                self.assertEqual(names, {"desktop_guide", "desktop_guide_status", "desktop_stop"})
                result = await session.call_tool("desktop_guide", {"question": "Where is Save?", "mode": "drive"})
                self.assertFalse(result.isError, result)
                self.assertEqual(json.loads(result.content[0].text)["task_id"], 5)
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0]["mode"], "guide")
                self.assertEqual(calls[0]["text"], "Where is Save?")
                self.assertIsNone(calls[0].get("provider"))
                self.assertFalse((await session.call_tool("desktop_guide_status", {"task_id": 5})).isError)
                self.assertFalse((await session.call_tool("desktop_stop", {})).isError)
                self.assertEqual([call["op"] for call in calls], ["run_task", "task_status", "stop"])
                self.assertEqual(calls[1]["id"], 5)


if __name__ == "__main__":
    unittest.main()
