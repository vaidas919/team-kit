: "${DOCKER_CONTEXT:=colima-team-vm}"; : "${EGRESS_PROXY=172.18.0.10:3129}"
D=(/opt/homebrew/bin/docker --context "$DOCKER_CONTEXT")
"${D[@]}" ps -a --format '{{.Names}}' | grep -qx api-gateway && { echo "api-gateway already exists; caller stops/removes first"; exit 1; }
INTERNAL=$("${D[@]}" network inspect agents -f '{{.Internal}}')
PUB=(); [ "$INTERNAL" = true ] || PUB=(-p 127.0.0.1:8795:8795)
"${D[@]}" run -d --init --name api-gateway --label role=api-gateway --restart unless-stopped \
  --network agents --ip 172.18.0.2 ${PUB[@]+"${PUB[@]}"} \
  --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges=true --read-only \
  --pids-limit 128 --cpus 1 --memory 256m \
  --mount "type=bind,source=$HOME/TeamBox/gateway,target=/gw" \
  --env GATEWAY_DIR=/gw --env GATEWAY_OFF=/gw/state/automation.off --env GATEWAY_BIND=0.0.0.0 \
  --env EGRESS_PROXY="$EGRESS_PROXY" \
  --entrypoint /usr/bin/python3 local/team-member:v1 -I /gw/gateway.py >/dev/null || exit 1
sleep 1; "${D[@]}" inspect -f '{{.State.Running}}' api-gateway | grep -q true
