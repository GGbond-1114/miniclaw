import os
import glob
import yaml
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.messages import SystemMessage

def load_file_content(filepath: str) -> str:
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            return f.read()
    except Exception as e:
        print(f"Warning: Could not read {filepath}: {e}")
        return ""

def load_skills_snapshot(skills_dir: str = "backend/skills") -> str:
    snapshot = "<available_skills>\n"
    # Find all SKILL.md files
    skill_files = glob.glob(os.path.join(skills_dir, "**/SKILL.md"), recursive=True)
    
    for skill_file in skill_files:
        try:
            content = load_file_content(skill_file)
            if content.startswith("---"):
                parts = content.split("---", 2)
                if len(parts) >= 3:
                    frontmatter_str = parts[1]
                    frontmatter = yaml.safe_load(frontmatter_str)
                    name = frontmatter.get("name", "unknown")
                    desc = frontmatter.get("description", "No description")
                    # relative path from project root
                    # Assuming backend/skills is under root
                    rel_path = os.path.relpath(skill_file, start=".")
                    # Ensure path separators are forward slashes for cross-platform consistency
                    rel_path = rel_path.replace("\\", "/")
                    
                    snapshot += f"  <skill>\n    <name>{name}</name>\n    <description>{desc}</description>\n    <location>{rel_path}</location>\n  </skill>\n"
        except Exception as e:
            print(f"Error processing skill {skill_file}: {e}")
            
    snapshot += "</available_skills>"
    return snapshot

def build_system_prompt() -> str:
    # 1. Skills
    skills = load_skills_snapshot()
    
    # 2. Soul
    soul = load_file_content("backend/workspace/SOUL.md")
    
    # 3. Identity
    identity = load_file_content("backend/workspace/IDENTITY.md")
    
    # 4. User
    user = load_file_content("backend/workspace/USER.md")
    
    # 5. Agents
    agents = load_file_content("backend/workspace/AGENTS.md")
    
    # 6. Memory
    memory = load_file_content("backend/memory/MEMORY.md")
    
    prompt = f"""
{skills}

{soul}

{identity}

{user}

{agents}

{memory}
"""
    return prompt
