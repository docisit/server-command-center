/**
 * Shared helpers for device auto-connect (Thunderbird/Android autoconfig XML &
 * Apple iOS/iPadOS/macOS .mobileconfig profiles). Pure XML builders + download helper —
 * used by the Mail tab "Device Auto-Connect Setup" card and VirtualMailManager.
 */

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** RFC 4122-ish UUID with a fallback for non-secure contexts (static export over http). */
export function randomUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().toUpperCase();
  }
  const hex = "0123456789ABCDEF";
  let out = "";
  for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)];
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-4${out.slice(13, 16)}-A${out.slice(17, 20)}-${out.slice(20, 32)}`;
}

/** Thunderbird / Android autoconfig XML (matches the server-side Rust builder). */
export function buildMailAutoconfigXml(domain: string, mailHost: string): string {
  const dom = xmlEscape(domain.trim().toLowerCase());
  const host = xmlEscape((mailHost || `mail.${domain}`).trim().toLowerCase());
  return `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="${dom}">
    <domain>${dom}</domain>
    <displayName>${dom} Mail</displayName>
    <displayShortName>${dom}</displayShortName>
    <incomingServer type="imap">
      <hostname>${host}</hostname>
      <port>993</port>
      <socketType>SSL</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>${host}</hostname>
      <port>587</port>
      <socketType>STARTTLS</socketType>
      <authentication>password-cleartext</authentication>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>`;
}

export interface AppleMailProfileOptions {
  email: string;
  user: string;
  domain: string;
  mailHost: string;
  displayName?: string;
  /** Optional: embed the mailbox password so the device connects without prompting. */
  password?: string;
}

/** Apple .mobileconfig profile with a com.apple.mail.managed IMAP/SMTP payload. */
export function buildAppleMobileConfigXml(opts: AppleMailProfileOptions): string {
  const email = xmlEscape(opts.email);
  const domain = xmlEscape(opts.domain);
  const user = xmlEscape(opts.user);
  const host = xmlEscape((opts.mailHost || `mail.${opts.domain}`).trim().toLowerCase());
  const displayName = xmlEscape(opts.displayName?.trim() || opts.email);
  const uuid1 = randomUuid();
  const uuid2 = randomUuid();
  const password = opts.password?.trim();
  const passXml = password
    ? `
      <key>IncomingMailServerPassword</key>
      <string>${xmlEscape(password)}</string>
      <key>OutgoingMailServerPassword</key>
      <string>${xmlEscape(password)}</string>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>EmailAccountDescription</key>
      <string>${email}</string>
      <key>EmailAccountName</key>
      <string>${displayName}</string>
      <key>EmailAccountType</key>
      <string>EmailTypeIMAP</string>
      <key>EmailAddress</key>
      <string>${email}</string>
      <key>IncomingMailServerAuthentication</key>
      <string>EmailAuthPassword</string>
      <key>IncomingMailServerHostName</key>
      <string>${host}</string>
      <key>IncomingMailServerPortNumber</key>
      <integer>993</integer>
      <key>IncomingMailServerUseSSL</key>
      <true/>
      <key>IncomingMailServerUsername</key>
      <string>${email}</string>
      <key>OutgoingMailServerAuthentication</key>
      <string>EmailAuthPassword</string>
      <key>OutgoingMailServerHostName</key>
      <string>${host}</string>
      <key>OutgoingMailServerPortNumber</key>
      <integer>587</integer>
      <key>OutgoingMailServerUseSSL</key>
      <true/>
      <key>OutgoingMailServerUsername</key>
      <string>${email}</string>
      <key>OutgoingPasswordSameAsIncomingPassword</key>
      <true/>${passXml}
      <key>PayloadDescription</key>
      <string>Configures secure IMAP/SMTP email for ${email}</string>
      <key>PayloadDisplayName</key>
      <string>${email}</string>
      <key>PayloadIdentifier</key>
      <string>org.scc.mail.${domain}.${user}</string>
      <key>PayloadType</key>
      <string>com.apple.mail.managed</string>
      <key>PayloadUUID</key>
      <string>${uuid1}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>PreventAppSheet</key>
      <false/>
      <key>PreventMove</key>
      <false/>
      <key>SMIMEEnabled</key>
      <false/>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>One-Click Secure Email Configuration for ${email}</string>
  <key>PayloadDisplayName</key>
  <string>${domain} Mail (${email})</string>
  <key>PayloadIdentifier</key>
  <string>org.scc.profile.${domain}.${user}</string>
  <key>PayloadOrganization</key>
  <string>Server Command Center</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${uuid2}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>`;
}

/** Triggers a browser download for generated XML / .mobileconfig content. */
export function triggerFileDownload(
  filename: string,
  content: string,
  mime: string
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
