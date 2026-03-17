from collections.abc import Callable

from langchain_community.tools import ShellTool
from langchain_community.tools.file_management import ListDirectoryTool, ReadFileTool, WriteFileTool
from langchain_experimental.tools import PythonREPLTool
from langchain_experimental.utilities.python import PythonREPL
from langchain_core.tools import BaseTool, Tool
import requests
import html2text
from backend.tools.rag_tool import get_rag_tool

ToolFactory = Callable[[str], BaseTool]

# Default timeout for Python REPL execution (seconds)
PYTHON_REPL_TIMEOUT = 30


def get_terminal_tool(root_dir: str = "."):
    return ShellTool(ask_human_input=True)


class _TimeoutPythonREPLTool(PythonREPLTool):
    """PythonREPLTool wrapper that enforces an execution timeout."""

    timeout: int = PYTHON_REPL_TIMEOUT

    def _run(self, query: str, **kwargs) -> str:
        if self.sanitize_input:
            query = query.strip().strip("```python").strip("```").strip()
        return self.python_repl.run(query, timeout=self.timeout)


def get_python_repl_tool(root_dir: str = "."):
    return _TimeoutPythonREPLTool(timeout=PYTHON_REPL_TIMEOUT)


def get_read_file_tool(root_dir: str = "."):
    return ReadFileTool(root_dir=root_dir)


def get_write_file_tool(root_dir: str = "."):
    return WriteFileTool(root_dir=root_dir)


def get_list_directory_tool(root_dir: str = "."):
    return ListDirectoryTool(root_dir=root_dir)


def fetch_url_wrapper(url: str) -> str:
    """Fetches a URL and returns its content as Markdown."""
    try:
        response = requests.get(url, timeout=10)
        response.raise_for_status()
        
        # Convert HTML to Markdown
        h = html2text.HTML2Text()
        h.ignore_links = False
        markdown_content = h.handle(response.text)
        
        return markdown_content[:10000] # Limit content size
    except Exception as e:
        return f"Error fetching URL: {str(e)}"

def get_fetch_tool():
    return Tool(
        name="fetch_url",
        func=fetch_url_wrapper,
        description="Useful for getting the content of a specific URL. Input should be a valid URL string."
    )


def get_core_tool_factories() -> dict[str, ToolFactory]:
    return {
        "terminal": get_terminal_tool,
        "python_repl": get_python_repl_tool,
        "fetch_url": lambda root_dir=".": get_fetch_tool(),
        "read_file": get_read_file_tool,
        "write_file": get_write_file_tool,
        "list_directory": get_list_directory_tool,
        "search_knowledge_base": lambda root_dir=".": get_rag_tool(),
    }


def get_core_tool_specs(root_dir: str = ".") -> list[dict[str, str]]:
    specs: list[dict[str, str]] = []
    for name, factory in get_core_tool_factories().items():
        tool = factory(root_dir)
        specs.append(
            {
                "name": name,
                "display_name": getattr(tool, "name", name),
                "description": getattr(tool, "description", ""),
            }
        )
    return specs


def get_core_tools(root_dir: str = "."):
    factories = get_core_tool_factories()
    return [factory(root_dir) for factory in factories.values()]


def get_core_tools_by_name(tool_names: list[str], root_dir: str = ".") -> list[BaseTool]:
    factories = get_core_tool_factories()
    tools: list[BaseTool] = []
    for name in tool_names:
        factory = factories.get(name)
        if factory is None:
            continue
        tools.append(factory(root_dir))
    return tools
