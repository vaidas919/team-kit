#!/bin/bash
# Builds the whole team on an empty Mac, Linux system or WSL2 distribution: virtual machine (Mac), images, networks, code server, chat, memory, local model, members.
# Linux and WSL2: an administrator runs linux/prepare first. Run this in the team's own account:   system/install.sh            (running it again repairs and updates; data is kept)
set -euo pipefail; export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin; umask 022
S=$(cd "$(dirname "$0")" && pwd); cd "$S"; T0=$SECONDS; N=9
say(){ printf '\n[%s/%s] %s (%ss)\n' "$1" "$N" "$2" "$((SECONDS-T0))"; }
die(){ echo "STOP: $*" >&2; exit 1; }
CONF=${TEAM_CONF:-$S/team.conf}; [ -f "$CONF" ] || cp "$S/team.conf.example" "$CONF"; . "$CONF"
NAMES=$S/names; [ -f "$NAMES" ] || cp "$S/names.example" "$NAMES"; ./apply-names "$NAMES" >/dev/null || exit 1
. "$S/images/pins"; . "$S/platform.sh"; MEMBERS="architect lead builder maker reviewer"; B=$TEAM_HOME/TeamBox; U=$(id -un)
( while sleep 15; do printf '  ... still working (%ss)\n' "$((SECONDS-T0))"; done ) & HB=$!; trap 'kill $HB 2>/dev/null || true' EXIT

say 1 "check this computer"
case "$OS/$(uname -m)" in mac/arm64|linux/x86_64|linux/aarch64) ;; *) die "this recipe is for a Mac with Apple silicon, or 64-bit Linux and WSL2";; esac
[ "$(id -u)" != 0 ] || die "run it as the team's own account, not as root"
[ "$HOME" = "$TEAM_HOME" ] || die "TEAM_HOME in team.conf is not the home of this account"
for v in "$TEAM_HOME" "$TEAM_ROOT" "$DROP_DIR"; do [[ $v =~ ^/[A-Za-z0-9._/-]+$ ]] || die "a folder in team.conf has a space or an odd sign: $v"; done
for m in builder maker reviewer lead architect; do case $m in lead|architect) v=${CODEX_MODEL_LEADERS:-};; *) v=${CODEX_MODEL_WRITERS:-};; esac
  [ -z "$v" ] || [[ $v =~ ^[a-z0-9.-]+$ ]] || die "a Codex model name in team.conf is wrong: $v"; done
LOCAL_CTX=${LOCAL_CTX:-8192}; LOCAL_KEEP=${LOCAL_KEEP:-30m}; export LOCAL_MODEL LOCAL_CTX
[[ $LOCAL_KEEP =~ ^[0-9]+[smh]$ ]] || die "LOCAL_KEEP in team.conf is wrong: $LOCAL_KEEP"
for v in "$LOCAL_CTX" "$CHAT_PORT" "$FORGE_PORT" "$WINDOW_PORT" "$MODEL_PORT" "$VM_CPUS" "$VM_MEMORY_GB" "$VM_DISK_GB"; do [[ $v =~ ^[0-9]+$ ]] || die "a number in team.conf is wrong: $v"; done
miss=; for c in $([ $OS = mac ] && echo colima || echo iptables) docker ollama node python3 git curl openssl lsof perl; do command -v $c >/dev/null || miss="$miss $c"; done
[ -z "$miss" ] || { [ $OS = mac ] && die "missing:$miss. Install with: brew install colima docker ollama node git"; die "missing:$miss. An administrator runs: sudo team-kit/system/linux/prepare $U (from a copy of the kit in the administrator's own account)"; }
[ $OS = mac ] || docker --host "$SOCK" version >/dev/null 2>&1 || die "Docker does not answer. An administrator runs: sudo team-kit/system/linux/prepare $U (from a copy of the kit in the administrator's own account) (then log in again)"
[[ $OWNER_USER =~ ^[A-Za-z0-9._-]+$ && $U =~ ^[A-Za-z0-9._-]+$ && $CLAUDE_CODE_VERSION =~ ^[A-Za-z0-9.-]+$ ]] || die "a name in team.conf has an odd sign"
chmod 700 "$TEAM_HOME"; open=
for u in $HOMES/*/; do u=${u%/}; [ -d "$u" ] || continue; case $u in "$HOME"|"$HOMES"/Shared) continue;; esac; [[ $HOME == "$u"/* ]] && continue; [ -r "$u" ] && [ -x "$u" ] && open="$open $u"; done
[ -z "$open" ] || die "this account can look into:$open. The safety check would refuse to start the team. An administrator closes it with: sudo chmod 700$open"

say 2 "put the files in place"
render(){ # file -> stdout, settings filled in
  sed -e "s#@TEAM_HOME@#$TEAM_HOME#g" -e "s#@TEAM_ROOT@#$TEAM_ROOT#g" -e "s#@DROP_DIR@#$DROP_DIR#g" -e "s#@TEAM_USER@#$U#g" -e "s#@OWNER_USER@#$OWNER_USER#g" \
      -e "s#@OS@#$OS#g" -e "s#@SOCK@#$SOCK#g" -e "s#@DOCKER@#$DOCKER#g" -e "s#@BIN@#$BIN#g" -e "s#@OLLAMA@#$OLLAMA#g" -e "s#@HOMES@#$HOMES#g" -e "s#@HOST_IP@#$HOST_IP#g" -e "s#@AGENTS_NET@#$AGENTS_NET#g" -e "s#@EGRESS_NET@#$EGRESS_NET#g" -e "s#@MEM_NET@#$MEM_NET#g" -e "s#@TRY_NET@#$TRY_NET#g" -e "s#@AGENTS_SUBNET@#$AGENTS_SUBNET#g" -e "s#@EGRESS_SUBNET@#$EGRESS_SUBNET#g" -e "s#@MEM_SUBNET@#$MEM_SUBNET#g" -e "s#@TRY_SUBNET@#$TRY_SUBNET#g" -e "s#@PRIV_C@#$PRIV_C#g" -e "s#@MAC_DNS_IP@#$MAC_DNS_IP#g" -e "s#@MEMBER_HOME@#$MEMBER_HOME#g" -e "s#@WINDOW_IP@#$WINDOW_IP#g" -e "s#@FORGE_IP@#$FORGE_IP#g" -e "s#@FORGE_IN@#$FORGE_IN#g" -e "s#@VM_DATA@#$VM_DATA#g" \
      -e "s#@LOCAL_MODEL@#$LOCAL_MODEL#g" -e "s#@HANDBOOK@#$HANDBOOK#g" -e "s#@CHAT_PORT@#$CHAT_PORT#g" -e "s#@FORGE_PORT@#$FORGE_PORT#g" -e "s#@WINDOW_PORT@#$WINDOW_PORT#g" -e "s#@MODEL_PORT@#$MODEL_PORT#g" -e "s#@LOCAL_CTX@#$LOCAL_CTX#g" -e "s#@LOCAL_KEEP@#$LOCAL_KEEP#g" \
      -e "s#@VM_CPUS@#$VM_CPUS#g" -e "s#@VM_MEMORY_GB@#$VM_MEMORY_GB#g" -e "s#@VM_DISK_GB@#$VM_DISK_GB#g" -e "s#@CIMG@#$CIMG#g" -e "s#@FIMG@#$FIMG#g" -e "s#@MEMBERS@#$MEMBERS#g" -e "s#@MEMBERS_COMMA@#${MEMBERS// /,}#g" "$1"; }
put(){ mkdir -p "$(dirname "$2")"; render "$1" > "$2.new"; chmod "${3:-644}" "$2.new"; mv -f "$2.new" "$2"; }
tree(){ (cd "$1"; find . -type f) | while read -r f; do put "$1/$f" "$2/$f" "${3:-644}"; done; }
mkdir -p "$B"/{shared/knowledge,shared/rules,shared/mac-jobs,chat-host/{data,secret},memory/{models,prog,record/src,idx/tmp,feed-state,logs},gateway/state,egress,team-tools,drop} "$TEAM_HOME/bin" "$DROP_DIR"/{undelivered,team-chat-mirror}
for m in builder maker reviewer lead architect; do case $m in lead|architect) v=${CODEX_MODEL_LEADERS:-};; *) v=${CODEX_MODEL_WRITERS:-};; esac   # a model set in team.conf wins; empty leaves any file in place
  [ -z "$v" ] || echo "$v" > "$B/codex-model.$m"; done
if [ "$OWNER_USER" = "$U" ]; then mkdir -p "$DROP_DIR/to-team"; elif [ ! -d "$DROP_DIR/to-team" ]; then echo "   messages from the account $OWNER_USER need their own folder. An administrator runs: sudo install -d -o $OWNER_USER -m 755 $DROP_DIR/to-team"; fi
chmod 700 "$B" "$B/memory" "$B/gateway" "$B/chat-host/secret"
tree profiles "$B/profiles"; tree egress "$B/egress"
# the team may have installed newer versions of its own chat and memory: those stay, unless you run UPDATE=yes ./install.sh
if [ ! -f "$B/chat-host/app/server.js" ] || [ "${UPDATE:-}" = yes ]; then
  [ ! -d "$B/chat-host/app" ] || chmod -R u+w "$B/chat-host/app"; tree chat "$B/chat-host/app"; rm -f "$B/chat-host/app/start-chat"; fi
if [ ! -f "$B/memory/prog/memory.py" ] || [ "${UPDATE:-}" = yes ]; then put memory/memory.py "$B/memory/prog/memory.py"; fi
put chat/start-chat "$B/chat-host/start-chat"
chmod u+w "$B/chat-host/app" "$B/chat-host/app/team-roster.json"; ./apply-names "$NAMES" "$B/chat-host/app/team-roster.json"   # names are only a label over the roles
mkdir -p "$B/shared/programs-running"/{chat/public,memory}
cp -f "$B/memory/prog/memory.py" "$B/shared/programs-running/memory/"; for f in local-first.js server.js public/app.js public/index.html public/style.css; do cp -f "$B/chat-host/app/$f" "$B/shared/programs-running/chat/$f"; done
put gateway/gateway.py "$B/gateway/gateway.py"; tree gateway/launch.d "$B/gateway/launch.d"
for f in guard.json caps.json; do [ -f "$B/gateway/$f" ] || put gateway/$f "$B/gateway/$f"; done
put gateway/report "$TEAM_HOME/bin/gw-report" 755; put checks/agent-oversight.sh "$TEAM_HOME/.agent-audit/agent-oversight.sh" 755; put runner/machine "$TEAM_HOME/.agent-audit/machine" 755
[ -f "$B/architect-work/TASKS.md" ] || { mkdir -p "$B/architect-work"; printf '# Tasks\n\nOne line per task: - [ ] task | why: ... | with: member | left: next step\n' > "$B/architect-work/TASKS.md"; }
echo "$ENGINE" > "$B/engine"; mkdir -p "$B/codex-login"; chmod 700 "$B/codex-login"
[ -f "$B/memory/record/sources.tsv" ] || : > "$B/memory/record/sources.tsv"
for m in $MEMBERS; do
  mkdir -p "$B/$m-home/.claude" "$B/$m-work"/{inbox/done,outbox/chat,notes} "$B/chat-host/in-$m" "$B/team-tools/$m"
  { render members/rules-common.md; render members/rules-$m.md; ./apply-names "$NAMES"; } > "$B/$m-work/CLAUDE.md"; put members/settings.json "$B/$m-home/.claude/settings.json"
  put members/start-$m "$TEAM_HOME/bin/start-$m" 700; put members/merge "$B/team-tools/$m/merge" 755; echo "$m" > "$B/team-tools/$m/name"; [ -f "$B/team-tools/$m/repos.json" ] || echo '[]' > "$B/team-tools/$m/repos.json"
  [ $m = architect ] || { put members/review "$B/$m-home/review" 755; echo "$m" > "$B/$m-home/.review-as"; }
  [ -f "$B/$m-work/handoff.md" ] || echo "First run: nothing done yet." > "$B/$m-work/handoff.md"
  [ -f "$B/$m-home/.claude/.claude.json" ] || echo '{"hasCompletedOnboarding": true}' > "$B/$m-home/.claude/.claude.json"
done
mkdir -p "$B/architect-work"/{decisions,outbox/mac}; [ -f "$B/architect-work/START.md" ] || echo "Nothing open." > "$B/architect-work/START.md"
for f in attach.py store.py brief-member.py; do put decisions/$f "$B/architect-work/decisions/$f" 755; done
[ -f "$B/architect-work/decisions/decisions.json" ] || put decisions/decisions.json "$B/architect-work/decisions/decisions.json" 600
R=$(mktemp -d); tree runner "$R"; cp "$NAMES" "$R/names"; chmod 644 "$R/names"; chmod 755 "$R"/{machine,forge-reach,memory-feed,memory-start,member-codex,team-ctl,team-start,team-update}
if cmp -s <(cd "$R" && cat *) <(cd "$TEAM_ROOT" 2>/dev/null && cat $(ls "$R")); then :
elif [[ $TEAM_ROOT == "$TEAM_HOME"/* ]]; then mkdir -p "$TEAM_ROOT"; cp -p "$R"/* "$TEAM_ROOT/"
else rm -rf "$B/drop/runner"; mkdir -p "$B/drop/runner"; cp -p "$R"/* "$B/drop/runner/"; NEEDROOT=1; fi; rm -rf "$R"

say 3 "the machine the containers run in"
if [ $OS = linux ]; then "$TEAM_HOME/.agent-audit/machine" up || die "the machine could not be prepared (above)"; else
Y="$TEAM_HOME/.colima/team-vm/colima.yaml"
if colima list 2>/dev/null | grep -Eq '^team-vm +Running'; then
  g=$(awk '$1=="gatewayAddress:"{print $2; exit}' "$Y" 2>/dev/null); [ -z "$g" ] || [ "$g" = "$HOST_IP" ] || die "the virtual machine runs with the address $g for this Mac, team.conf says $HOST_IP. Put the old addresses into team.conf (MAC_HOST_IP, MAC_DNS_IP) and run this again"
  echo "   already running"; else put vm/colima.yaml "$Y"; put vm/override.yaml "$TEAM_HOME/.colima/_lima/_config/override.yaml"; colima start team-vm 2>&1 | tail -3; fi
! lsof -nP -a -u "$U" -iTCP -sTCP:LISTEN 2>/dev/null | grep -E '^limactl.*TCP \*:' || { colima stop team-vm; die "the virtual machine opened a port to the network (above); it was stopped"; }
fi
D(){ docker --host "$SOCK" "$@"; }
D version >/dev/null || die "Docker does not answer"

say 4 "images"
D build $([ $OS = linux ] && echo --network host) --build-arg BASE="$BIMG" --build-arg MEMBER_HOME="$MEMBER_HOME" --build-arg CLAUDE_CODE_VERSION="$CLAUDE_CODE_VERSION" --build-arg CODEX_VERSION="$CODEX_VERSION" -t local/team-member:v1 -f images/Dockerfile.member images 2>&1 | tail -2
for i in "$CIMG" "$FIMG" "$PIMG" "$LIMG"; do D image inspect "$i" >/dev/null 2>&1 || D pull -q "$i"; done

say 5 "networks"
for p in "agents $AGENTS_SUBNET" "egress-out $EGRESS_SUBNET" "mem-int $MEM_SUBNET"; do
  have=$(D network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' "${p% *}" 2>/dev/null) || continue
  [ "$have" = "${p#* }" ] || die "the network ${p% *} here is $have, team.conf says ${p#* }. Put the old numbers into the Networks block of team.conf (AGENTS_NET, EGRESS_NET, MEM_NET) and run this again"; done
D network inspect agents >/dev/null 2>&1 || D network create --internal --subnet $AGENTS_SUBNET agents >/dev/null
D network inspect egress-out >/dev/null 2>&1 || D network create --subnet $EGRESS_SUBNET egress-out >/dev/null
D network inspect mem-int >/dev/null 2>&1 || D network create --internal --subnet $MEM_SUBNET --label team=memory mem-int >/dev/null

say 6 "local model"
if ! curl -s -m 3 "http://127.0.0.1:$MODEL_PORT/api/version" >/dev/null; then OLLAMA_HOST=127.0.0.1:$MODEL_PORT ollama serve >/dev/null 2>&1 & OP=$!; for _ in $(seq 30); do curl -s -m 2 "http://127.0.0.1:$MODEL_PORT/api/version" >/dev/null && break; sleep 1; done; fi
for m in "$LOCAL_MODEL" nomic-embed-text; do OLLAMA_HOST=127.0.0.1:$MODEL_PORT ollama show $m >/dev/null 2>&1 || OLLAMA_HOST=127.0.0.1:$MODEL_PORT ollama pull $m 2>&1 | tail -1; done
models/make-models "$MODEL_PORT"
if [ ! -s "$B/memory/models/nomic-embed-text.gguf" ]; then
  g=$(OLLAMA_HOST=127.0.0.1:$MODEL_PORT ollama show nomic-embed-text --modelfile | awk '/^FROM \//{print $2; exit}'); [ -f "$g" ] || die "the file of nomic-embed-text was not found"
  cp "$g" "$B/memory/models/nomic-embed-text.gguf"; fi
if [ ! -f "$B/architect-work/decisions/decisions.vec" ]; then echo "work goes on" | OLLAMA_URL=http://127.0.0.1:$MODEL_PORT /usr/bin/python3 -I "$B/architect-work/decisions/store.py" find >/dev/null || echo "   the decision search is made at the first start"; fi
[ -z "${OP:-}" ] || kill "$OP" 2>/dev/null || true

say 7 "code server, chat and way out"
for p in password viewer-password; do f="$B/chat-host/secret/$p"; [ -s "$f" ] || (umask 077; openssl rand -base64 18 | tr -d '\n' > "$f"); done
for x in forge/start-forge egress/start-egress; do render $x > "$B/.x"; bash "$B/.x"; rm -f "$B/.x"; done
bash "$B/chat-host/start-chat"; D inspect api-gateway >/dev/null 2>&1 || EGRESS_PROXY=$AGENTS_NET.10:3129 DOCKER_HOST= bash "$B/gateway/launch.d/api-gateway.sh"
SOCK=$SOCK AGENTS_NET=$AGENTS_NET FORGE_PORT=$FORGE_PORT TEAM_HOME=$TEAM_HOME /usr/bin/python3 -I forge/setup-forge.py "$TEAM_HOME" "$FORGE_PORT" "$S" $MEMBERS

say 8 "team programs"
if [ -n "${NEEDROOT:-}" ]; then
  echo "   The start programs belong to root, so the team cannot change them. An administrator runs once:"
  h=$(cd "$B/drop/runner" && cat * | shasum -a 256 | cut -c1-64)
  echo "   (it copies them to a folder of root first, and stops if they are not the ones made just now)"
  echo "   sudo /bin/bash -c 'set -eu; T=\$(mktemp -d); cp -P $B/drop/runner/* \$T/; [ -z \"\$(find \$T ! -type d ! -type f)\" ]; [ \"\$(cat \$T/* | shasum -a 256 | cut -c1-64)\" = $h ] || { echo changed, nothing copied; exit 1; }; install -d -o root -g $ROOTGRP -m 755 $TEAM_ROOT; install -o root -g $ROOTGRP -m 755 \$T/* $TEAM_ROOT/; rm -rf \$T; echo copied'"
else "$TEAM_ROOT/memory-start" | sed 's/^/  /' || echo "   the memory is slow to answer (a busy or small computer); it goes on by itself, check.sh shows when it is there"; fi

say 9 "check"
kill $HB 2>/dev/null || true; wait $HB 2>/dev/null || true
"$S/check.sh" || true
echo; echo "DONE ($((SECONDS-T0))s). Chat: http://127.0.0.1:$CHAT_PORT (password in $B/chat-host/secret/password)"
if [ "$ENGINE" = codex ]; then [ -s "$B/codex-login/auth.json" ] || echo "Left for you: sign in with your own ChatGPT account: system/codex-login    Then: system/team start"
else [ -s "$B/gateway/api.key" ] || echo "Left for you: put your own Claude API key into $B/gateway/api.key (chmod 600). Then: system/team start"; fi
