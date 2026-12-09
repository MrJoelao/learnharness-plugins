/** Catalog of deterministic sandbox lab scenarios. Pure data: the backend runs `setupScript` inside the sandbox. */
import type { LabCheck } from "./lab-checks.ts";

export const SANDBOX_IMAGES = ["alpine:3.20"] as const;
export type SandboxImage = (typeof SANDBOX_IMAGES)[number];

export type ScenarioId = "wrong-permission" | "service-port" | "broken-path-env" | "hostname-resolution";

export interface LabScenario {
  id: ScenarioId;
  title: string;
  /** Student-facing goal. States what must work, never how to fix it. */
  objective: string;
  image: SandboxImage;
  /**
   * Constant POSIX sh run as root (without capabilities) through `docker exec <name> sh -c <script>`.
   * Nothing from the user or the model is ever interpolated into it.
   */
  setupScript: string;
  /** Run with the read-only classifier like any other check; deterministic on a fresh sandbox. */
  check: LabCheck;
  /** Progressive, socratic; none of them is the literal fix. */
  hints: readonly [string, string, string];
}

function scenario(fields: Omit<LabScenario, "check" | "image"> & Pick<LabCheck, "verificationCommand" | "assertions">): LabScenario {
  const { verificationCommand, assertions, ...rest } = fields;
  return {
    ...rest,
    image: "alpine:3.20",
    check: {
      id: `scenario-${fields.id}`,
      title: fields.title,
      objective: fields.objective,
      hint: fields.hints[0],
      verificationCommand,
      expectedExitCode: 0,
      assertions,
      sourceRef: { kind: "scenario", label: fields.title },
    },
  };
}

export const LAB_SCENARIOS: readonly LabScenario[] = [
  scenario({
    id: "wrong-permission",
    title: "Script che non parte",
    objective: "Lo script /home/lab/run.sh deve poter essere eseguito dal suo proprietario. Non riscriverne il contenuto.",
    setupScript: `set -eu
mkdir -p /home/lab
cat > /home/lab/run.sh <<'EOF'
#!/bin/sh
echo "backup completato"
EOF
chmod 644 /home/lab/run.sh
`,
    verificationCommand: "test -x /home/lab/run.sh",
    assertions: [],
    hints: [
      "Prova a eseguire lo script: che errore ricevi, e cosa ti dice?",
      "Guarda i permessi del file con ls -l: quali bit ha il proprietario, e quale serve per eseguire un file?",
      "Sei il proprietario del file, quindi puoi cambiarne i permessi senza privilegi speciali. Al proprietario manca solo il permesso di esecuzione.",
    ],
  }),
  scenario({
    id: "service-port",
    title: "Servizio sulla porta sbagliata",
    objective: "Il servizio labsvc deve ascoltare sulla porta TCP 8080, come dice /etc/labsvc/README.",
    setupScript: `set -eu
mkdir -p /etc/labsvc
cat > /etc/labsvc/labsvc.conf <<'EOF'
# Porta TCP su cui ascolta labsvc
PORT=8081
EOF
cat > /etc/labsvc/README <<'EOF'
labsvc deve accettare connessioni sulla porta TCP 8080.
Configurazione: /etc/labsvc/labsvc.conf
Avvio in background: labsvc &
EOF
cat > /usr/local/bin/labsvc <<'EOF'
#!/bin/sh
. /etc/labsvc/labsvc.conf
exec nc -lk -p "$PORT" -e /bin/echo labsvc-ok
EOF
chmod 755 /usr/local/bin/labsvc
setsid labsvc </dev/null >/dev/null 2>&1 &
i=0
until netstat -ltn | grep -q ':8081 '; do
  i=$((i + 1))
  [ "$i" -le 50 ] || exit 1
  sleep 0.1
done
`,
    verificationCommand: "netstat -ltn",
    assertions: [{ kind: "stdout-matches", pattern: ":8080\\s" }],
    hints: [
      "Su quale porta dovrebbe ascoltare labsvc, e su quale ascolta davvero? Quale comando elenca le porte in ascolto?",
      "Da dove legge labsvc la porta? Leggi il suo script di avvio e il file di configurazione che carica.",
      "Cambiare la configurazione non basta: il processo già avviato resta sulla porta vecchia. Fermalo e riavvialo come indicato nel README.",
    ],
  }),
  scenario({
    id: "broken-path-env",
    title: "Comando non trovato nel PATH",
    objective: "labtool è installato in /opt/labtool/bin, ma digitando labtool la shell risponde \"not found\". Rendilo eseguibile per nome da qualunque nuova shell, senza modificare /opt/labtool.",
    setupScript: `set -eu
mkdir -p /opt/labtool/bin
cat > /opt/labtool/bin/labtool <<'EOF'
#!/bin/sh
echo "labtool 1.0: pronto"
EOF
chmod 755 /opt/labtool/bin/labtool
ln -s /opt/labtool/bni/labtool /usr/local/bin/labtool
`,
    verificationCommand: "which labtool",
    assertions: [],
    hints: [
      "Quando digiti il nome di un comando, in quali cartelle lo cerca la shell? Come puoi vederle?",
      "Una delle cartelle del PATH contiene già una voce chiamata labtool. Che tipo di file è, e dove porta davvero?",
      "Un export PATH vale solo per la shell corrente, e la verifica apre una shell nuova. Serve una voce, in una cartella già presente nel PATH, che porti al file giusto.",
    ],
  }),
  scenario({
    id: "hostname-resolution",
    title: "Nome host risolto male",
    objective: "Il nome db.lab deve risolversi all'indirizzo 10.0.0.5. Il container non ha rete né DNS.",
    setupScript: `set -eu
echo '10.0.0.99 db.lab' >> /etc/hosts
`,
    verificationCommand: "getent hosts db.lab",
    assertions: [{ kind: "stdout-matches", pattern: "^10\\.0\\.0\\.5\\s" }],
    hints: [
      "A quale indirizzo risolve oggi db.lab? Quale comando lo chiede al sistema senza usare la rete?",
      "Senza DNS, da quale file arriva quella risposta? Cerca db.lab lì dentro.",
      "/etc/hosts è montato da Docker: gli strumenti che lo sostituiscono con un file nuovo falliscono con \"Resource busy\". Modificalo sul posto, con un editor che riscrive lo stesso file.",
    ],
  }),
];

export function getScenario(id: string): LabScenario | null {
  return LAB_SCENARIOS.find((candidate) => candidate.id === id) ?? null;
}
