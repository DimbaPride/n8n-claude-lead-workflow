# Source me: shared environment for the local n8n demo instance.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export N8N_USER_FOLDER="$ROOT/.n8n-data"
export N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false N8N_PERSONALIZATION_ENABLED=false N8N_PORT=${N8N_PORT:-5678}
export N8N_BIN="$ROOT/node_modules/n8n/bin/n8n"
# n8n 2.x needs Node >= 24. Set NODE24 to a node 24 binary if your default node is older.
export NODE_BIN="${NODE24:-node}"
