#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

if [ ! -f .env ]; then
    cp .env.example .env
    chmod 600 .env
    echo 'Configure .env (TOKEN and Discord IDs), then run this script again.' >&2
    exit 1
fi
if [ ! -e cookies.txt ]; then
    (umask 077; printf '# Netscape HTTP Cookie File\n' > cookies.txt)
fi

docker compose config --quiet
python3 - <<'PY'
import json
import subprocess
import sys

config = json.loads(subprocess.check_output(
    ['docker', 'compose', 'config', '--format', 'json'], text=True))
env = config['services']['streambot']['environment']
errors = []
for key in ('GUILD_ID', 'COMMAND_CHANNEL_ID', 'VIDEO_CHANNEL_ID'):
    value = str(env.get(key, ''))
    if not value.isascii() or not value.isdigit() or not 0 < int(value) < 2**64:
        errors.append(f'{key}: identifiant Discord invalide')
if not env.get('TOKEN'):
    errors.append('TOKEN: manquant')
if env.get('SERVER_ENABLED') == 'true' and not env.get('SERVER_PASSWORD'):
    errors.append('SERVER_PASSWORD: manquant')
if errors:
    print('\n'.join(errors), file=sys.stderr)
    sys.exit(1)
print('Configuration locale validée. Les identifiants restent à vérifier auprès de Discord.')
PY

if ! docker info >/dev/null 2>&1; then
    echo 'Moteur Docker inaccessible. Exécuter depuis un terminal autorisé à utiliser Docker.' >&2
    exit 1
fi

docker compose pull
docker compose up -d
docker compose ps

python3 - <<'PY'
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request

config = json.loads(subprocess.check_output(
    ['docker', 'compose', 'config', '--format', 'json'], text=True))
service = config['services']['streambot']
if service['environment'].get('SERVER_ENABLED') != 'true':
    sys.exit(0)
port = service['ports'][0]['published']
url = f'http://127.0.0.1:{port}/'
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
for attempt in range(15):
    try:
        with opener.open(url, timeout=2) as response:
            if response.status == 200:
                print(f'Interface web accessible : {url}')
                print('Vérifier ensuite la connexion Discord dans : docker compose logs --tail=100 streambot')
                sys.exit(0)
    except urllib.error.HTTPError as exc:
        if exc.code == 401:
            print(f'Interface web accessible et protégée : {url}')
            sys.exit(0)
    except (OSError, urllib.error.URLError):
        pass
    time.sleep(2)
print('Interface web indisponible. Consulter : docker compose logs --tail=100 streambot', file=sys.stderr)
sys.exit(1)
PY
