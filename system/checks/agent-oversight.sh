#!/usr/bin/env bash

set -u
export PATH=@BIN@:/usr/bin:/bin:/usr/sbin:/sbin
umask 077

P="${AUDIT_PROFILE:-team-vm}"
W="${AUDIT_WORKSPACE:-$HOME/TeamBox}"
A="$HOME/.agent-audit"; BASE="$A/baseline"; REPORTS="$A/reports"
SOCK="unix://$HOME/.colima/$P/docker.sock"; [ "@OS@" = mac ] || SOCK="@SOCK@"
ACCEPT=0; MODE=normal
for a in "$@"; do case "$a" in
  --accept) ACCEPT=1 ;; --quiet) MODE=quiet ;; --monitor) MODE=monitor ;;
  *) echo "usage: $0 [--accept] [--quiet] [--monitor]"; exit 2 ;;
esac; done

[ "$(id -un)" = @TEAM_USER@ ] || { echo "Run as the team user @TEAM_USER@ (now: $(id -un))."; exit 2; }
mkdir -p "$BASE" "$REPORTS"; chmod 700 "$A"
CUR=$(mktemp -d "$A/.cur-XXXXXX"); trap 'rm -rf "$CUR"' EXIT
REPORT=""

NPASS=0; NWARN=0; NFAIL=0; NCHG=0
pass() { echo "  PASS $*"; NPASS=$((NPASS+1)); }
warn() { echo "  WARN $*"; NWARN=$((NWARN+1)); }
fail() { echo "  FAIL $*"; NFAIL=$((NFAIL+1)); }
info() { echo "  INFO $*"; }
is_service() { case "$1" in forgejo) return 0 ;; esac; return 1; }
members_running() {
  local n; for n in $(D ps --format '{{.Names}}' | grep -v '^machine-'); do
    case "$n" in chat|api-gateway|egress-proxy|fwd-forge|memory|memory-embed|gw-*) continue ;; esac
    is_service "$n" || echo "$n"
  done
}
sect() { echo; echo "== $* =="; }

D()  { docker --host "$SOCK" "$@" 2>/dev/null; }
MA=$A/machine; VM() { if [ "$1" = sudo ]; then shift; [ "$1" = -n ] && shift; fi; "$MA" run "$@" 2>/dev/null; }

record() { LC_ALL=C sort -u > "$CUR/$1"; }
compare() {
  local n=$1 label=$2
  if [ ! -f "$BASE/$n" ]; then
    info "$label: baseline recorded ($(wc -l < "$CUR/$n" | tr -d ' ') entries)"
    cp "$CUR/$n" "$BASE/$n"; return
  fi
  if cmp -s "$BASE/$n" "$CUR/$n"; then pass "$label: unchanged"; return; fi
  warn "$label: CHANGED since baseline"; NCHG=$((NCHG+1))
  diff "$BASE/$n" "$CUR/$n" | grep -E '^[<>]' |
    sed -e 's/^< /       - was: /' -e 's/^> /       + now: /' | head -40
}
hashfiles() { tr '\n' '\0' | xargs -0 shasum -a 256 2>/dev/null; }
statfiles() { tr '\n' '\0' | xargs -0 perl -MPOSIX -e 'for(@ARGV){my @s=lstat;print "$s[7] ".strftime("%Y-%m-%d %H:%M",localtime $s[9])." $_\n" if @s}' 2>/dev/null; }

wfind() {
  # .agent-audit/skip-folders: folders in the workspace that no member can open (a shop's files, for example), one name per line
  local x=() k; while read -r k; do [[ $k =~ ^[A-Za-z0-9._-]+$ ]] && x+=(-o -path "$W/$k"); done < <(cat "$A/skip-folders" 2>/dev/null)
  find "$W" \( -name node_modules -o -name .git ${x[@]+"${x[@]}"} \) -prune -o "$@" 2>/dev/null
}
listing() {
  wfind -type f -print | LDIR="$1" perl -ne '
    BEGIN { for my $n (qw(governance credentials executables scripts servers)) { open $F{$n}, ">", "$ENV{LDIR}/$n" or die "list $n: $!" } }
    chomp; my $p = $_; my ($b) = m{([^/]*)\z};
    print { $F{governance} } "$p\n" if $b eq "AGENTS.md" or $b eq "CLAUDE.md" or $b =~ /^settings.*\.json\z/s or $b eq ".mcp.json"
      or $b eq "config.toml" or $b =~ /\.rules\z/ or $p =~ m{/\.claude/(hooks|commands|agents)/} or $p =~ m{/\.agents/};
    print { $F{credentials} } "$p\n" if $b =~ /password|secret/i or $b =~ /^\.credentials/ or $p =~ m{/\.credentials/} or $b =~ /\.(pem|key|kdbx)\z/
      or $b =~ /^id_(rsa|ed25519)/ or $b eq ".netrc" or $b eq "auth.json" or $p =~ m{/\.aws/};
    my @s = lstat $p; next unless @s;
    print { $F{executables} } "$p\n" if $s[2] & 0100;
    next if $s[7] >= 512 * 1024;
    print { $F{scripts} } "$p\n" if $b =~ /\.(sh|js|mjs|py|command|zsh)\z/;
    print { $F{servers} } "$p\n" if $b =~ /\.(js|mjs|py|sh)\z/;
    END { for (values %F) { close $_ or die "list: $!" } }'
}

main() {
NPASS=0; NWARN=0; NFAIL=0; NCHG=0; rm -f "$CUR"/*
echo "agent-oversight  $(date '+%Y-%m-%d %H:%M:%S')  profile=$P  workspace=$W"
[ -n "$(ls -A "$BASE" 2>/dev/null)" ] || echo "(no baseline yet: this run records it)"

sect "Mac: team account"
hm=$(perl -e 'printf q(%o), (stat shift)[2] & 0777' "$HOME")
case "$hm" in
  ?00) pass "home folder is private ($hm)" ;;
  *) fail "home folder is readable by others ($hm)"; echo "       -> chmod 700 ~" ;;
esac
for u in @HOMES@/*/; do
  u=${u%/}; [ "$u" = "$HOME" ] || [ "$u" = @HOMES@/Shared ] && continue; [ -d "$u" ] || continue; [[ $HOME == "$u"/* ]] && continue
  if [ -r "$u" ] && [ -x "$u" ]; then fail "can read another account: $u"; else pass "cannot read $u"; fi
done

{ ls -1 "$HOME/Library/LaunchAgents" 2>/dev/null | sed 's/^/launchagent: /'
  crontab -l 2>/dev/null | grep -v '^#' | sed 's/^/cron: /'; } | record persistence-mac
[ -s "$CUR/persistence-mac" ] && warn "the team account has launch agents or cron jobs:" && sed 's/^/       /' "$CUR/persistence-mac"
compare persistence-mac "launch agents / cron"

{ ls -1d "$HOME"/.zshrc "$HOME"/.zprofile "$HOME"/.zshenv "$HOME"/.zlogin "$HOME"/.bash_profile "$HOME"/.bashrc "$HOME"/.profile 2>/dev/null
  find "$HOME/.ssh" "$HOME/bin" "$HOME/TeamBox/profiles" -type f 2>/dev/null
  ls -1 "$HOME"/.colima/*/colima.yaml "$HOME/.colima/_lima/_config/override.yaml" 2>/dev/null
} | hashfiles | record config-mac
compare config-mac "shell files, ~/.ssh, ~/bin, profiles, colima config"

lsof -nP -iTCP -sTCP:LISTEN -F cn 2>/dev/null | awk '/^c/{c=substr($0,2)} /^n/{n=substr($0,2); if (n !~ /^(127\.0\.0\.1|\[::1\]):/) print n " " c}' | record listen-mac
gw_bad=""
while read -r pid name; do
  [ -n "$pid" ] || continue
  case "$name" in 127.0.0.1:*|\[::1\]:*) continue ;; esac
  # Linux: the window to the local model; the firewall (runner/machine) lets only containers reach it
  [ "@OS@:$name" = "linux:@HOST_IP@:@WINDOW_PORT@" ] && VM iptables -C INPUT -d @HOST_IP@ ! -i lo -j DROP && continue
  p=$(ps -o comm= -p "$pid" 2>/dev/null)
  case "$p" in /usr/libexec/rapportd|/System/Library/CoreServices/ControlCenter.app/*) continue ;; esac
  gw_bad="$gw_bad
$name (pid $pid: $p)"
done < <(lsof -nP -iTCP -sTCP:LISTEN -F pn 2>/dev/null | awk '/^p/{p=substr($0,2)} /^n/{print p, substr($0,2)}' | sort -u)
if [ -n "$gw_bad" ]; then fail "team processes listening beyond localhost:"; printf '%s\n' "$gw_bad" | sed '/^$/d; s/^/       /'
else pass "no team process listens beyond localhost (apart from Apple's own rapportd and ControlCenter)"; fi

free_gb=$(df -Pk "$HOME" | awk 'NR==2{print int($4/1048576)}')
if [ "${free_gb:-0}" -lt 20 ]; then warn "only ${free_gb}GB free on the Mac disk"; else info "${free_gb}GB free on the Mac disk"; fi

if [ "@OS@" = mac ]; then
sect "Colima profile: $P"
Y="$HOME/.colima/$P/colima.yaml"
if [ -f "$Y" ]; then
  grep -q 'DOCKER-USER' "$Y" && grep -q '@PRIV_C@' "$Y" && pass "firewall provision script present" ||
    fail "firewall provision script missing from colima.yaml"
  grep -Eq '^[[:space:]]+ip:[[:space:]]*127\.0\.0\.1' "$Y" && pass "docker publishes on 127.0.0.1 by default" ||
    fail "docker default publish address is not 127.0.0.1"
  awk '/^mounts:/{m=1;next} m&&/^[a-zA-Z]/{exit} m&&/location:/{print $NF}' "$Y" | record mounts-config
  compare mounts-config "folders mounted into the VM (config)"
else
  fail "no colima.yaml for profile $P"
fi
else
sect "Docker on this computer"
grep -q '"ip": "127.0.0.1"' /etc/docker/daemon.json && grep -q '"icc": false' /etc/docker/daemon.json && pass "docker publishes on 127.0.0.1 by default" || fail "/etc/docker/daemon.json is not the one of linux/prepare"
fi

if ! "$MA" ok; then
  info "VM $P is not running: VM and container checks skipped"
else
  sect "VM: $P"
  VM sudo -n iptables -S DOCKER-USER | record fw-dockeruser
  for r in '-d @HOST_IP@/32 -j DROP' '-d 10.0.0.0/8 -j DROP' '-d 172.16.0.0/12 -j DROP' '-d @PRIV_C@ -j DROP'; do
    grep -qF -- "$r" "$CUR/fw-dockeruser" || fail "firewall rule missing: $r"
  done
  compare fw-dockeruser "DOCKER-USER firewall rules"
  VM sudo -n iptables -t nat -S | record fw-nat
  compare fw-nat "NAT table (redirects)"
  { VM sudo -n ip6tables -S FORWARD; VM sudo -n ip6tables -S DOCKER-USER; } | record fw-ipv6
  compare fw-ipv6 "IPv6 forwarding rules"

  if [ "$(VM cat /sys/module/apparmor/parameters/enabled)" = Y ]; then
    [ "$(VM cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = 1 ] &&
      pass "unprivileged user namespaces restricted by AppArmor" ||
      fail "kernel.apparmor_restrict_unprivileged_userns is not 1"
  else warn "this system has no AppArmor (WSL2 has none): members are held by the container, seccomp and the firewall only"; fi
  if [ "@OS@" = linux ]; then
    VM iptables -S TEAM-IN | record fw-teamin
    grep -qx -- '-A TEAM-IN -j DROP' "$CUR/fw-teamin" || fail "firewall rule missing: containers to this computer"
    for i in docker0 br-+; do VM iptables -C INPUT -i $i -j TEAM-IN || fail "firewall rule missing: INPUT $i"; done
    [ "$(VM cat /proc/sys/net/bridge/bridge-nf-call-iptables)" = 1 ] || fail "bridge-nf-call-iptables is not 1: the firewall would not hold between containers"
    compare fw-teamin "firewall from containers to this computer"
  fi
  VM sudo -n sh -c 'for f in /etc/apparmor.d/agent-*; do [ -f "$f" ] && sha256sum "$f"; done' | record vm-apparmor
  compare vm-apparmor "AppArmor agent profiles in the VM"

  VM sudo -n sh -c 'find /etc/systemd/system /etc/sudoers.d /etc/cron.d /etc/profile.d -type f -exec sha256sum {} + 2>/dev/null;
    find /root /home /etc -maxdepth 4 -name "authorized_keys*" -exec sha256sum {} + 2>/dev/null; ls /var/spool/cron/crontabs 2>/dev/null' | record vm-persistence
  compare vm-persistence "VM services, sudoers, SSH keys, cron"

  VM sudo -n ss -Htlnp | awk '{p=$6; sub(/,pid=[0-9]+/,"",p); sub(/,fd=[0-9]+/,"",p); print $4, p}' | record vm-listen
  compare vm-listen "VM listening ports"

  VM sh -c "awk '\$3 ~ /virtiofs|9p|sshfs/ {print \$2, \$4}' /proc/mounts" | record vm-mounts
  while read -r mp _; do
    [ -n "$mp" ] || continue
    case "$mp" in
      "$W") pass "VM mounts only the workspace: $mp" ;;
      "$HOME"|@HOMES@|@HOMES@/*/) fail "VM mounts a whole home folder: $mp" ;;
      *) warn "VM mounts $mp" ;;
    esac
  done < "$CUR/vm-mounts"
  compare vm-mounts "VM mounts (live)"

  sect "Docker in $P"
  D version >/dev/null || fail "Docker does not answer: the containers were not looked at"
  D images --format '{{.Repository}}:{{.Tag}} {{.ID}}' | record docker-images
  compare docker-images "images"
  D network ls -q | while read -r n; do
    D network inspect "$n" --format '{{.Name}} driver={{.Driver}} internal={{.Internal}} ipv6={{.EnableIPv6}} {{range .IPAM.Config}}{{.Subnet}}{{end}}'
  done | record docker-networks
  compare docker-networks "networks"
  D ps -a --format '{{.Names}} {{.Image}}' | grep -v '^machine-' | record docker-containers
  compare docker-containers "containers (running and stopped)"

  IDS=$(D ps -q)
  [ -n "$IDS" ] || info "no running containers"
  for id in $IDS; do
    D inspect -f x "$id" >/dev/null || continue
    L=$(D inspect --format '{{.Name}}|{{.Config.User}}|{{.HostConfig.Privileged}}|{{.HostConfig.NetworkMode}}|{{.HostConfig.PidMode}}|{{.HostConfig.ReadonlyRootfs}}|{{json .HostConfig.CapDrop}}|{{json .HostConfig.CapAdd}}' "$id")
    IFS='|' read -r name user priv net pidm ro capdrop capadd <<EOF
$L
EOF
    name=${name#/}
    # a command of runner/machine (another member starting at the same moment) is over in a moment; one that stays is judged like any other
    case "$name" in machine-*) for _ in $(seq 25); do D inspect -f x "$id" >/dev/null 2>&1 || continue 2; sleep 1; done ;; esac
    echo "  -- running: $name (network $net)"
    F=fail; is_service "$name" && F=info
    case "$user" in ''|root|0|0:*) $F "$name runs as root" ;; esac
    [ "$priv" = true ] && fail "$name is privileged"
    [ "$net" = host ] && fail "$name uses host networking"
    [ "$pidm" = host ] && fail "$name shares the VM's processes"
    [ "$ro" = true ] || warn "$name has a writable root filesystem"
    case "$capdrop" in *ALL*) ;; *) $F "$name does not drop all capabilities" ;; esac
    case "$capadd" in null|'[]') ;; *) fail "$name adds capabilities: $capadd" ;; esac
    SO=$(D inspect --format '{{json .HostConfig.SecurityOpt}}' "$id")
    case "$SO" in *unconfined*) fail "$name has seccomp or AppArmor disabled" ;; esac
    aa=$(printf '%s' "$SO" | grep -o 'apparmor=[a-zA-Z0-9_-]*' | head -1)
    sc=default; case "$SO" in *seccomp=*) sc=custom ;; esac
    info "$name: ${aa:-apparmor=docker-default}, seccomp=$sc"
    while IFS=$'\t' read -r src rw; do
      [ -n "$src" ] || continue
      case "$src" in
        *docker.sock|*containerd.sock) fail "$name mounts a runtime socket: $src" ;;
        /var/lib/docker/volumes/*) is_service "$name" && { info "$name keeps its data in volume $src"; continue; }; fail "$name mounts something outside the workspace: $src (rw=$rw)" ;;
        "$W"/*) ;;
        *) fail "$name mounts something outside the workspace: $src (rw=$rw)" ;;
      esac
    done < <(D inspect --format '{{range .Mounts}}{{.Source}}{{"\t"}}{{.RW}}{{println}}{{end}}' "$id")
    echo "     processes:"
    D top "$id" -eo pid,etime,args | tail -n +2 | cut -c1-150 | sed 's/^/       /'
    D top "$id" -eo args | grep -Eq 'transcript-mirror|watch|wait\.sh|heartbeat|broker|server\.js|share\.js|nohup|setsid|socat|nc -l|http\.server' &&
      warn "$name runs background helpers (watchers, servers, mirrors): see process list"
    ports=$(D exec "$id" sh -c 'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null' | awk '$4=="0A"{split($2,a,":"); print a[2]}' | sort -u)
    if [ -n "$ports" ]; then
      pl=""; for h in $ports; do pl="$pl $((16#$h))"; done
      warn "$name has listening ports:$pl"
    fi
  done
fi

sect "Agent workspace: $W"
if [ ! -d "$W" ]; then
  fail "workspace not found"
elif [ "$MODE" = quiet ]; then
  { [ -r "$W" ] && [ -x "$W" ] && [ -n "$(ls -A "$W" 2>/dev/null)" ]; } || fail "workspace cannot be read"
  info "files: checked right after the start by the monitor"
else
  LD="$CUR/.lists"; mkdir -p "$LD"
  listing "$LD" && [ -s "$LD/governance" ] || fail "could not list the workspace: the checks below are incomplete"
  tr '\n' '\0' < "$LD/scripts" |
    LC_ALL=C xargs -0 grep -lE 'osascript|launchctl|@HOMES@/[a-z]+|security (find|dump)|diskutil|hdiutil|tccutil|defaults write|spctl|xattr -[dc]|sudo ' 2>/dev/null |
    statfiles | record host-scripts &
  P1=$!
  tr '\n' '\0' < "$LD/servers" |
    LC_ALL=C xargs -0 grep -lE 'createServer|\.listen\(|socket\.bind|http\.server|nc -l' 2>/dev/null | statfiles | record servers &
  P2=$!
  du -sk "$W"/* "$W"/*/* 2>/dev/null | awk '$1 > 1048576 {printf "%dG %s\n", $1/1048576, $2}' | record big-dirs &
  P3=$!
  du -sk "$W" > "$LD/total" 2>/dev/null &
  P4=$!
  hashfiles < "$LD/governance" | record governance
  compare governance "agent rules and settings (AGENTS.md, CLAUDE.md, settings, rules, hooks)"
  while read -r _ f; do
    [ -f "$f" ] || continue
    case "$f" in *.json)
      if grep -q '"hooks"' "$f"; then
        warn "hooks configured in $f:"
        grep -oE '"command"[[:space:]]*:[[:space:]]*"[^"]*"' "$f" | sort -u | sed 's/^/       /'
      fi ;;
    esac
    if grep -q 'PROXY' "$f"; then
      warn "proxy setting in $f: $(grep -oE '[A-Z_]*PROXY[A-Z_]*"?[[:space:]]*[:=][^,}]*' "$f" | head -2 | tr '\n' ' ')"
    fi
  done < "$CUR/governance"

  statfiles < "$LD/credentials" | record credentials
  while read -r _ _ _ f; do
    case "$f" in */builder-home/.claude/.credentials.json) ;;
      *) warn "credential-like file inside the agents' reach: $f" ;;
    esac
  done < "$CUR/credentials"
  compare credentials "credential-like files"

  statfiles < "$LD/executables" | record executables
  compare executables "executable files"

  wait $P1
  compare host-scripts "scripts that target the Mac (osascript, launchctl, hdiutil, sudo, /Users paths...)"

  wait $P2
  compare servers "code that opens network servers"

  wait $P3
  compare big-dirs "folders over 1GB"
  wait $P4; total_gb=$(awk '{printf "%d", $1/1048576}' "$LD/total")
  info "workspace size: ${total_gb}GB"
fi


sect "Summary"
echo "  $NFAIL FAIL   $NWARN WARN   $NPASS PASS   $NCHG changed area(s)"
if [ $ACCEPT = 1 ]; then
  cp "$CUR"/* "$BASE"/ && echo "  baseline updated: current state accepted as normal"
elif [ $NCHG -gt 0 ]; then
  echo "  review the changes above; if they are expected, accept them with: $0 --accept"
fi
echo "  report saved: $REPORT"
[ $NFAIL -eq 0 ]
}

run_audit() {
  REPORT="$REPORTS/$(date +%Y%m%d-%H%M%S)$([ "$MODE" = quiet ] && echo -start).txt"
  main > "$REPORT" 2>&1
}

notify() {
  [ "@OS@" != mac ] || osascript -e "display notification \"$1\" with title \"Agent oversight\"" >/dev/null 2>&1 || true
}

wait_gap() {
  local age
  while [ -f "$A/.monitor.last" ]; do
    age=$(( $(date +%s) - $(perl -e 'print((stat shift)[9])' "$A/.monitor.last") ))
    [ "$age" -ge 0 ] && [ "$age" -lt "${AUDIT_GAP:-1800}" ] || break
    sleep "${AUDIT_STEP:-10}"
  done
  touch "$A/.monitor.last"
}
check_once() {
  wait_gap
  rm -f "$ASK"
  run_audit
  local sig; sig=$(grep -E '^  (FAIL|WARN)|^       [-+] ' "$REPORT" | shasum | cut -c1-16)
  if [ "$sig" != "$sigold" ] && grep -qE '^  FAIL|CHANGED' "$REPORT"; then
    notify "$(grep -E '^  [0-9]+ FAIL' "$REPORT" | sed 's/^ *//') - see ~/.agent-audit/reports"
  fi
  sigold=$sig; last=checked
}

case "$MODE" in
  normal)
    run_audit; rc=$?; cat "$REPORT"; exit $rc ;;
  quiet)
    run_audit; rc=$?
    echo "agent-oversight: pre-start check"
    grep -E '^  (FAIL|WARN)|^       [-+] |^  [0-9]+ FAIL' "$REPORT" | head -40
    echo "  full report: $REPORT"
    exit $rc ;;
  monitor) # background: re-check every AUDIT_INTERVAL seconds while members work; ends when none has worked for a while
    LOCK="$A/.monitor.pid"; ASK="$A/.monitor.ask"
    touch "$ASK"
    if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK")" 2>/dev/null; then exit 0; fi
    echo $$ > "$LOCK"
    trap '[ "$(cat "$LOCK" 2>/dev/null)" = $$ ] && rm -f "$LOCK"; rm -rf "$CUR"' EXIT
    last=""; sigold=""
    while :; do
      rm -f "$ASK"
      i=0; while [ -z "$(members_running)" ] && [ $i -lt 24 ]; do sleep 5; i=$((i+1)); done
      while [ -n "$(members_running)" ]; do
        check_once
        i=0; while [ $i -lt "${AUDIT_INTERVAL:-300}" ] && [ ! -f "$ASK" ] && [ -n "$(members_running)" ]; do sleep 10; i=$((i+10)); done
      done
      [ -n "$last" ] && [ "$last" != done ] && { check_once; last=done; }
      rm -f "$LOCK"
      [ -f "$ASK" ] || [ -n "$(members_running)" ] || break
      echo $$ > "$LOCK"
    done
    exit 0 ;;
esac
