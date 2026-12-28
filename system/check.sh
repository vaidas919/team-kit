#!/bin/bash
# Looks whether everything stands as it should; changes nothing in the team.
set -u; export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
S=$(cd "$(dirname "$0")" && pwd); . "${TEAM_CONF:-$S/team.conf}"; B=$TEAM_HOME/TeamBox; BAD=0
D(){ docker --host "unix://$TEAM_HOME/.colima/team-vm/docker.sock" "$@" 2>/dev/null; }
t(){ local n=$1; shift; if "$@" >/dev/null 2>&1; then echo "   ok    $n"; else echo "   FAULT $n"; BAD=$((BAD+1)); fi; }
up(){ [ "$(D inspect -f '{{.State.Running}}' "$1")" = true ]; }
inside(){ local n=$1; shift; D run --rm --network "$n" --entrypoint /bin/bash local/team-member:v1 -c "$*"; }
t "virtual machine" D version
for c in forgejo chat egress-proxy api-gateway; do t "container $c runs" up $c; done
if [ -x "$TEAM_ROOT/memory-start" ]; then for c in memory memory-embed; do t "container $c runs" up $c; done
  t "team memory answers" D exec memory python3 -I -c 'import urllib.request as u; assert u.urlopen("http://127.0.0.1:8090/health",timeout=5).status==200'; fi
t "nothing of the machine is open to the network" bash -c "! lsof -nP -a -u $(id -un) -iTCP -sTCP:LISTEN | grep -E '^(limactl|ssh).*TCP \\*:'"
t "chat asks for its password" bash -c "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$CHAT_PORT/ | grep -qE '^(200|302|401)$'"
t "code server answers" curl -sf "http://127.0.0.1:$FORGE_PORT/api/healthz"
t "Claude Code in the member image" bash -c "docker --host unix://$TEAM_HOME/.colima/team-vm/docker.sock run --rm local/team-member:v1 --version | grep -q Claude"
t "members reach Anthropic through the proxy" inside agents "curl -s -m 20 -o /dev/null -w '%{http_code}' -x http://172.18.0.10:3129 https://api.anthropic.com/v1/models | grep -q 401"
t "members reach nothing else" inside agents "! curl -s -m 8 -o /dev/null -x http://172.18.0.10:3129 https://example.com && ! curl -s -m 5 -o /dev/null https://example.com"
t "members do not reach the Mac" inside agents "! curl -s -m 5 -o /dev/null http://192.168.5.2:$FORGE_PORT/"
t "start programs in $TEAM_ROOT" test -x "$TEAM_ROOT/team-start"
if [[ $TEAM_ROOT != "$TEAM_HOME"/* ]]; then t "start programs belong to root" bash -c "[ \$(stat -f %u '$TEAM_ROOT/team-start') = 0 ]"; fi
for f in "$B/gateway/api.key" "$B/chat-host/secret/password"; do [ ! -e "$f" ] || t "$(basename "$f") is private" bash -c "[ \$(stat -f %Lp '$f') = 600 ]"; done
t "safety check lets members start" "$TEAM_HOME/.agent-audit/agent-oversight.sh" --quiet
[ $BAD = 0 ] && echo "   everything stands" || { echo "   $BAD fault(s)"; exit 1; }
