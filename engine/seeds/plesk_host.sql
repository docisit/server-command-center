-- Plesk-migrated host: layout override for /var/www/<domain>/
INSERT OR IGNORE INTO hosts (name, ssh_host, ssh_user, ssh_port, os, role)
  VALUES ('plesk-old', '203.0.113.5', 'admin', 22, 'ubuntu-24.04', 'web');

INSERT OR REPLACE INTO facts (host_id, subject, predicate, object, source)
  SELECT id, 'layout', 'app_root',    '/var/www/<domain>/',            'user' FROM hosts WHERE name = 'plesk-old'
  UNION ALL
  SELECT id, 'layout', 'static_root', '/var/www/<domain>/public_html', 'user' FROM hosts WHERE name = 'plesk-old'
  UNION ALL
  SELECT id, 'layout', 'drupal_root', '/var/www/<domain>/',            'user' FROM hosts WHERE name = 'plesk-old';
