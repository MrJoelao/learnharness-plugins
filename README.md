# LearnHarness Plugins

Questa repository raccoglie i plugin esterni per LearnHarness, la mia fork è qui: https://github.com/MrJoelao/learnharness

I plugin non fanno parte dell'app. Ognuno vive nella propria cartella, si compila da solo e si installa nella cartella `data/plugins/` di LearnHarness. Per ora la repo ne contiene uno. Cosa fa e come si installa lo trovi nel README dentro la sua cartella.

`registry.json` elenca i plugin scaricabili. Lo genera `npm run generate:registry` leggendo i workspace di `package.json`, quindi non va modificato a mano.

## Cosa c'è dentro

- `shelldesk/`, il plugin.
- `shared/`, gli stili e l'SDK condivisi tra i plugin.
- `scripts/`, gli strumenti per creare, validare e installare un plugin.
- `docs/`, la documentazione della Plugin API v1 e le linee guida di interfaccia.
- `AGENTS.md`, le regole per chi lavora sul codice con un agente AI.

## Lavorare sui plugin

Dalla radice funzionano questi comandi, che girano su tutti i workspace:

```bash
npm install
npm run typecheck
npm test
npm run build
```

Per validare un plugin, creare un nuovo plugin o installarne uno in LearnHarness:

```bash
npm run validate <id>
npm run create:plugin <id> "Nome" -- --template=lab
npm run install:plugin <id> [/percorso/a/data/plugins]   # predefinito: ~/.config/LearnHarness-forked/data/plugins
```

Attenzione: senza percorso, `install:plugin` scrive nel profilo desktop reale.

Per vedere e testare un plugin in una istanza isolata (host agganciato, nessun profilo reale):

```bash
npm ci && npm run plugin:setup && npm run plugin:doctor
npm run plugin:preview -- <id> --detach
npm run test:ui -- <id>
npm run plugin:stop
```

Dettagli, skill e sicurezza: [`docs/plugin-dev-harness.md`](docs/plugin-dev-harness.md).

Il template può essere `lab`, `library` o `tool`. Prima di scrivere codice conviene leggere `docs/plugin-authoring.md`.

## Licenza

AGPL-3.0, vedi [`LICENSE`](./LICENSE). Vale per tutta la repo e il build la copia in ogni bundle.
