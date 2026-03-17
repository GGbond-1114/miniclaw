from langchain.agents import create_agent
from langchain_openai import ChatOpenAI
from backend.tools.core_tools import get_core_tools
from backend.agent_core import build_system_prompt
from backend.subagent_system import SubagentRuntime
import os
from pathlib import Path
from dotenv import load_dotenv

ENV_FILE = Path(__file__).resolve().parents[1] / ".env"
load_dotenv(ENV_FILE)

def create_miniclaw_agent():
    # 1. Tools
    tools = get_core_tools()
    
    # 2. Model
    model_name = os.getenv("LLM_MODEL", "deepseek-chat")
    api_key = os.getenv("DEEPSEEK_API_KEY") or os.getenv("OPENAI_API_KEY")
    base_url = os.getenv("LLM_BASE_URL", "https://api.deepseek.com")
    temperature = float(os.getenv("LLM_TEMPERATURE", "0"))

    model = ChatOpenAI(
        model=model_name,
        temperature=temperature,
        api_key=api_key,
        base_url=base_url,
    )

    subagent_runtime = SubagentRuntime(
        default_model_name=model_name,
        api_key=api_key,
        base_url=base_url,
        temperature=temperature,
        root_dir=".",
    )
    task_tool = subagent_runtime.build_task_tool()
    if task_tool is not None:
        tools.append(task_tool)

    # 3. System Prompt
    system_prompt = build_system_prompt()
    subagent_prompt = subagent_runtime.build_system_prompt_section()
    if subagent_prompt:
        system_prompt = f"{system_prompt}\n\n{subagent_prompt}"

    # 4. Create Agent
    # Returns a CompiledStateGraph
    agent = create_agent(
        model=model,
        tools=tools,
        system_prompt=system_prompt
    )
    
    return agent
