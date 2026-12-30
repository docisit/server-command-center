from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field

class FirewallBackend(str, Enum):
    UFW = "ufw"
    FIREWALLD = "firewalld"
    NONE = "none"

class RuleAction(str, Enum):
    ALLOW = "allow"
    DENY = "deny"
    REJECT = "reject"

class Protocol(str, Enum):
    TCP = "tcp"
    UDP = "udp"
    ANY = "any"

class FirewallRule(BaseModel):
    port: Optional[int] = Field(None, ge=1, le=65535)
    protocol: Protocol = Protocol.TCP
    source_ip: Optional[str] = None  # e.g., "192.168.1.50" or "10.0.0.0/24"
    action: RuleAction = RuleAction.ALLOW
    zone: str = "public"             # Used by firewalld; ignored by ufw
    comment: Optional[str] = None    # Helpful for UI "eye candy" & auditing
