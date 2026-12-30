import uuid
from .schemas import FirewallRule, FirewallBackend
from .drivers import UfwDriver, FirewalldDriver

def generate_execution_plan(backend: FirewallBackend, rule: FirewallRule, operation: str = "add") -> dict:
    driver = UfwDriver() if backend == FirewallBackend.UFW else FirewalldDriver()
    
    apply_cmds = driver.add_rule(rule) if operation == "add" else driver.remove_rule(rule)
    rollback_cmds = driver.remove_rule(rule) if operation == "add" else driver.add_rule(rule)
    
    tx_id = str(uuid.uuid4())[:8]
    lock_file = f"/tmp/scc_fw_lock_{tx_id}"
    
    # Wrap apply commands with an automatic 60-second rollback timer
    rollback_joined = " && ".join(rollback_cmds)
    wrapped_script = (
        f"touch {lock_file} && "
        f"nohup bash -c 'sleep 60; if [ -f {lock_file} ]; then {rollback_joined}; rm -f {lock_file}; fi' >/dev/null 2>&1 & "
        f"{' && '.join(apply_cmds)}"
    )
    
    return {
        "transaction_id": tx_id,
        "backend": backend.value,
        "summary": f"{operation.upper()} {rule.action.value} rule for port {rule.port or 'ALL'} ({rule.source_ip or 'ANY'})",
        "preview_commands": apply_cmds,
        "rollback_commands": rollback_cmds,
        "wrapped_execution_script": wrapped_script,
        "confirm_command": f"rm -f {lock_file}"
    }
