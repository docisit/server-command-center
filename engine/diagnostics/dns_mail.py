import dns.resolver
import dns.reversename
from typing import Optional

def _get_resolver() -> dns.resolver.Resolver:
    res = dns.resolver.Resolver(configure=False)
    res.nameservers = ["1.1.1.1", "8.8.8.8"]
    res.lifetime = 5.0
    return res

def _query_records(resolver: dns.resolver.Resolver, name: str, rdtype: str) -> list[str]:
    try:
        answers = resolver.resolve(name, rdtype)
        return [r.to_text().strip('"') for r in answers]
    except Exception:
        return []

def run_dns_mail_audit(
    domain: str,
    server_ip: str,
    mail_hostname: Optional[str] = None,
    dkim_selector: str = "default",
) -> dict:
    resolver = _get_resolver()
    clean_domain = domain.strip().lower()
    expected_helo = (mail_hostname or f"mail.{clean_domain}").strip().lower().rstrip(".")

    # 1. Core Web & Mail DNS Records
    a_records = _query_records(resolver, clean_domain, "A")
    mx_records = _query_records(resolver, clean_domain, "MX")
    txt_records = _query_records(resolver, clean_domain, "TXT")
    dmarc_records = _query_records(resolver, f"_dmarc.{clean_domain}", "TXT")
    dkim_records = _query_records(resolver, f"{dkim_selector}._domainkey.{clean_domain}", "TXT")

    spf_records = [t for t in txt_records if t.lower().startswith("v=spf1")]

    # 2. Bare-Metal Reverse DNS (PTR) & Forward-Confirmed rDNS Check
    ptr_records: list[str] = []
    ptr_valid = False
    ptr_fcrdns_match = False
    arpa_zone = ""

    if server_ip:
        try:
            rev_name = dns.reversename.from_address(server_ip.strip())
            arpa_zone = str(rev_name)
            ptr_records = [p.rstrip(".").lower() for p in _query_records(resolver, arpa_zone, "PTR")]
            if ptr_records:
                primary_ptr = ptr_records[0]
                # Check if PTR matches expected mail hostname (or at least isn't a generic provider rDNS)
                ptr_valid = primary_ptr == expected_helo
                forward_ips = _query_records(resolver, primary_ptr, "A")
                ptr_fcrdns_match = server_ip.strip() in forward_ips
        except Exception:
            pass

    # 3. Build Plain-English Findings & Bare-Metal PTR Support Ticket Template
    issues: list[str] = []
    if server_ip and server_ip.strip() not in a_records:
        issues.append(f"A record for {clean_domain} ({a_records or 'none'}) does not point to {server_ip}.")
    if not mx_records:
        issues.append(f"No MX records found for {clean_domain}. Incoming email will bounce.")
    if not spf_records:
        issues.append("Missing SPF TXT record (v=spf1 ...). Receiving servers may reject mail.")
    if not dmarc_records:
        issues.append(f"Missing DMARC record at _dmarc.{clean_domain}.")
    if not dkim_records:
        issues.append(f"No DKIM key found for selector '{dkim_selector}._domainkey.{clean_domain}'.")

    ptr_ticket_email = None
    if server_ip and (not ptr_records or not ptr_valid or not ptr_fcrdns_match):
        current_ptr_str = ptr_records[0] if ptr_records else "NONE"
        issues.append(
            f"Bare-Metal PTR / rDNS mismatch on {server_ip}: currently '{current_ptr_str}', expected '{expected_helo}'."
        )
        ptr_ticket_email = {
            "subject": f"Reverse DNS (PTR) Update Request for IP {server_ip}",
            "body": (
                f"Hello Support Team,\n\n"
                f"We are hosting a bare-metal mail server on IP {server_ip} and need the Reverse DNS (PTR) record updated so outbound email passes FCrDNS verification.\n\n"
                f"IP Address: {server_ip}\n"
                f"Current PTR: {current_ptr_str}\n"
                f"Requested PTR Hostname: {expected_helo}\n\n"
                f"Forward DNS ({expected_helo} -> {server_ip}) is already configured.\n\n"
                f"Thank you!"
            ),
            "self_managed_dns_record": {
                "type": "PTR",
                "name": arpa_zone,
                "value": f"{expected_helo}.",
                "ttl": 3600,
            },
        }

    return {
        "domain": clean_domain,
        "server_ip": server_ip,
        "expected_mail_hostname": expected_helo,
        "healthy": len(issues) == 0,
        "records": {
            "a": a_records,
            "mx": mx_records,
            "spf": spf_records,
            "dkim": dkim_records,
            "dmarc": dmarc_records,
            "ptr": ptr_records,
        },
        "ptr_status": {
            "has_ptr": len(ptr_records) > 0,
            "matches_expected_hostname": ptr_valid,
            "forward_confirmed": ptr_fcrdns_match,
            "arpa_name": arpa_zone,
        },
        "issues": issues,
        "ptr_remediation": ptr_ticket_email,
    }
