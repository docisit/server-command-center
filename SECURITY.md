# Security Policy

## Reporting a Vulnerability

Please report suspected vulnerabilities privately through GitHub Security Advisories for this repository.

Include:

- Affected component and version
- Reproduction steps or a minimal proof of concept
- Potential impact
- Suggested remediation, if available

Do not open a public issue for an unpatched vulnerability. Do not include live credentials, private keys, sysadmin data, or sensitive server logs in reports.

## Supported Versions

Security support applies to the latest released version and the current `main` branch. Older releases may not receive fixes.

## Sensitive Areas

The highest-risk areas are SSH command execution, sudo escalation, firewall and SSH hardening, database operations, cloud backup credentials, and AI-generated action plans. Test security fixes against disposable infrastructure before deployment.
