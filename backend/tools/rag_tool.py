import os
from langchain_core.tools import Tool

KNOWLEDGE_DIR = "backend/knowledge"
STORAGE_DIR = "backend/storage"


def _ensure_platform_dirs() -> None:
    local_appdata = os.environ.get("LOCALAPPDATA")
    appdata = os.environ.get("APPDATA")
    temp_dir = os.path.join(STORAGE_DIR, ".tmp")

    if not local_appdata:
        os.environ["LOCALAPPDATA"] = os.path.abspath(os.path.join(STORAGE_DIR, ".localappdata"))
    if not appdata:
        os.environ["APPDATA"] = os.path.abspath(os.path.join(STORAGE_DIR, ".appdata"))

    os.makedirs(os.environ["LOCALAPPDATA"], exist_ok=True)
    os.makedirs(os.environ["APPDATA"], exist_ok=True)
    os.makedirs(temp_dir, exist_ok=True)
    os.environ.setdefault("TEMP", os.path.abspath(temp_dir))
    os.environ.setdefault("TMP", os.path.abspath(temp_dir))

def get_rag_tool():
    # Ensure directories exist
    os.makedirs(KNOWLEDGE_DIR, exist_ok=True)
    os.makedirs(STORAGE_DIR, exist_ok=True)

    def search_knowledge_base(query: str) -> str:
        try:
            _ensure_platform_dirs()
            from llama_index.core import (
                SimpleDirectoryReader,
                StorageContext,
                VectorStoreIndex,
                load_index_from_storage,
            )

            # Check if storage exists (simple check for docstore.json or similar)
            # Actually, just try to load, if fails, rebuild
            try:
                storage_context = StorageContext.from_defaults(persist_dir=STORAGE_DIR)
                index = load_index_from_storage(storage_context)
            except Exception:
                # Build index if documents exist
                if not os.path.exists(KNOWLEDGE_DIR) or not os.listdir(KNOWLEDGE_DIR):
                    return "Knowledge base is empty."
                
                documents = SimpleDirectoryReader(KNOWLEDGE_DIR).load_data()
                index = VectorStoreIndex.from_documents(documents)
                index.storage_context.persist(persist_dir=STORAGE_DIR)
            
            query_engine = index.as_query_engine()
            response = query_engine.query(query)
            return str(response)
        except Exception as e:
            return f"Error searching knowledge base: {str(e)}"

    return Tool(
        name="search_knowledge_base",
        func=search_knowledge_base,
        description="Search the local knowledge base for information. Useful for non-conversational queries about specific documents."
    )
