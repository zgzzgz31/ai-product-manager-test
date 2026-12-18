# Paste the entire block into the Linux cloud console or BaoTa terminal.
# No installation, configuration dump, key access or service restart.
(
  printf 'OS: '; sed -n 's/^PRETTY_NAME=//p' /etc/os-release
  if [ -x /www/server/nginx/sbin/nginx ]; then
    echo 'Nginx: BaoTa layout'
    /www/server/nginx/sbin/nginx -v 2>&1
  elif command -v nginx >/dev/null 2>&1; then
    command -v nginx; nginx -v 2>&1
  else echo 'Nginx: not found in PATH or BaoTa'; fi
  if command -v certbot >/dev/null 2>&1; then certbot --version; else echo 'Certbot: not in PATH'; fi
  for d in /www/server/panel/vhost/nginx /etc/nginx/conf.d /etc/nginx/sites-enabled; do
    if [ -d "$d" ]; then echo "Nginx directory: $d"; fi
  done
  if command -v ss >/dev/null 2>&1; then
    ss -H -ltn | awk '{n=split($4,a,":"); p=a[n]; busy[p]=1} END {print "80:", busy[80]?"busy":"free", "443:", busy[443]?"busy":"free", "13089:", busy[13089]?"busy":"free"}'
  else echo 'Local listener status unknown'; fi
  if command -v sshd >/dev/null 2>&1; then
    sshd -T 2>/dev/null | awk '$1=="port" || $1=="allowtcpforwarding" || $1=="gatewayports" || $1=="disableforwarding" {print} END {if (!NR) print "SSH settings unavailable to this account"}'
  else echo 'sshd: not in PATH'; fi
)
