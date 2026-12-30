from abc import ABC, abstractmethod
from .schemas import FirewallRule, RuleAction, Protocol

class BaseFirewallDriver(ABC):
    @abstractmethod
    def add_rule(self, rule: FirewallRule) -> list[str]:
        pass

    @abstractmethod
    def remove_rule(self, rule: FirewallRule) -> list[str]:
        pass

class UfwDriver(BaseFirewallDriver):
    def _format_rule(self, rule: FirewallRule) -> str:
        parts = [rule.action.value]
        if rule.source_ip:
            parts.extend(["from", rule.source_ip])
        else:
            parts.extend(["from", "any"])
        
        if rule.port:
            parts.extend(["to", "any", "port", str(rule.port)])
            if rule.protocol != Protocol.ANY:
                parts.extend(["proto", rule.protocol.value])
        
        if rule.comment:
            safe_comment = rule.comment.replace("'", "")
            parts.extend(["comment", f"'{safe_comment}'"])
            
        return " ".join(parts)

    def add_rule(self, rule: FirewallRule) -> list[str]:
        return [f"ufw {self._format_rule(rule)}"]

    def remove_rule(self, rule: FirewallRule) -> list[str]:
        # Strip comment for reliable deletion
        clean_rule = rule.model_copy(update={"comment": None})
        return [f"ufw delete {self._format_rule(clean_rule)}"]

class FirewalldDriver(BaseFirewallDriver):
    def _build_rich_rule(self, rule: FirewallRule) -> str:
        elements = ['rule family="ipv4"']
        if rule.source_ip:
            elements.append(f'source address="{rule.source_ip}"')
        if rule.port:
            proto = "tcp" if rule.protocol == Protocol.ANY else rule.protocol.value
            elements.append(f'port port="{rule.port}" protocol="{proto}"')
        
        action_str = "accept" if rule.action == RuleAction.ALLOW else rule.action.value
        elements.append(action_str)
        return " ".join(elements)

    def add_rule(self, rule: FirewallRule) -> list[str]:
        rich = self._build_rich_rule(rule)
        return [
            f"firewall-cmd --permanent --zone={rule.zone} --add-rich-rule='{rich}'",
            "firewall-cmd --reload"
        ]

    def remove_rule(self, rule: FirewallRule) -> list[str]:
        rich = self._build_rich_rule(rule)
        return [
            f"firewall-cmd --permanent --zone={rule.zone} --remove-rich-rule='{rich}'",
            "firewall-cmd --reload"
        ]
