from enum import Enum
from typing import Optional
from pydantic import BaseModel

class SourcePanel(str, Enum):
    SCC = "scc"
    CPANEL = "cpanel"
    PLESK = "plesk"
    VIRTUALMIN = "virtualmin"
    UNKNOWN = "unknown"

class SiteRuntime(str, Enum):
    STATIC = "static"
    PHP = "php"
    NODE = "node"
    PYTHON = "python"
    DOCKER = "docker"

class SccSiteManifest(BaseModel):
    domain: str
    is_subdomain: bool = False
    parent_domain: Optional[str] = None
    source_panel: SourcePanel = SourcePanel.SCC
    runtime: SiteRuntime = SiteRuntime.PHP
    runtime_version: str = "8.3"
    web_root_relpath: str = "files/"
    db_engine: Optional[str] = None      # "mysql", "mariadb", "postgres", or None
    db_name: Optional[str] = None
    db_dump_relpath: Optional[str] = None
    nginx_conf_relpath: str = "nginx.conf"
    ssl_enabled: bool = True
    http3_enabled: bool = True
