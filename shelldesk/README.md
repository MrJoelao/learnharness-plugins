# ShellDesk

ShellDesk è un plugin per LearnHarness che combina connessioni Docker/SSH, un terminale Linux reale, un viewer PDF a schede e un assistente AI con tre modalità di permesso (solo lettura, comandi con conferma, comandi autonomi).

## Prerequisiti

- LearnHarness con il runtime plugin compatibile con l'SDK incluso in `.sdk`.
- Docker CLI sul backend host per usare Docker; i daemon remoti devono usare un Docker context configurato con TLS.
- OpenSSH (`ssh` e `ssh-keyscan`) sul backend host per le connessioni SSH. Alias, `ProxyJump`, `ProxyCommand` e `HostKeyAlias` di `~/.ssh/config` sono supportati (vedi [Configurazione](docs/CONFIGURAZIONE.md)).
- Un modello configurato in LearnHarness per usare l'assistente.
- Build del plugin sullo stesso sistema e ABI Node del server LearnHarness: il bundle include il componente nativo di `node-pty`.

Consulta [Configurazione](docs/CONFIGURAZIONE.md), [Risoluzione problemi](docs/TROUBLESHOOTING.md) e [Checklist QA](docs/QA_CHECKLIST.md).

## Uso

1. Scegli Docker o SSH e seleziona o crea un profilo.
2. Dopo la connessione, scegli un container Docker in esecuzione o apri la shell SSH.
3. Apri PDF e file di testo locali con il selettore standard nell'area a schede. I file testuali si modificano con l'editor integrato; usa Salva o `Ctrl/Cmd+S` per scegliere la destinazione di salvataggio.
4. Il pannello AI resta a fianco e il terminale è flottante sopra la workspace. Invia una domanda dopo aver controllato l'anteprima dei dati che verranno inviati.

Nascondere o ridurre il pannello terminale non chiude la shell, e nemmeno uscire dalla workspace o chiudere la finestra: riaprendola ritrovi la stessa sessione con l'output recente. La terminano **Disconnect** e l'eliminazione del profilo (Disconnect solo nella workspace corrente; l'eliminazione del profilo in tutte le workspace), la riapertura dopo aver modificato host, porta, utente, endpoint o contesto del profilo, la chiusura di LearnHarness (su Windows e Linux chiudere l'ultima finestra chiude l'app) e la disattivazione del plugin. Una sessione SSH che non risponde per circa 90 secondi, per esempio dopo lo standby, viene segnalata come terminata.

## Dati e sicurezza

- Le password SSH vengono richieste interattivamente nel terminale e non vengono salvate. Le chiavi private restano nei percorsi locali e il plugin non ne legge né copia il contenuto.
- Il fingerprint host SSH viene mostrato al primo uso; un fingerprint diverso da quello salvato blocca la connessione.
- Connessioni Docker TCP dirette sono bloccate, anche tramite `DOCKER_HOST` senza `DOCKER_TLS_VERIFY`. Per un daemon remoto seleziona un context Docker configurato con TLS e verifica la configurazione del context prima dell'uso.
- L'accesso al socket o al gruppo `docker` può equivalere a privilegi root sull'host. Concedi al plugin accesso solo agli ambienti di cui ti fidi.
- I PDF aperti vengono salvati per impostazione iniziale in una cache IndexedDB locale al profilo dell'app, così schede, pagina e zoom si ripristinano al riavvio. La cache non viene inviata al backend e non è cifrata dal plugin. L'opzione "Ripristina i PDF aperti all’avvio" nelle impostazioni è disattivabile; spegnendola, ShellDesk elimina le copie salvate. I file testuali non vengono memorizzati dopo la chiusura della workspace.
- L'apertura dei file usa il selettore standard del sistema. Al salvataggio dei file testuali, ShellDesk propone il nome originale come destinazione: seleziona il file originale se vuoi sostituirlo. Se il runtime non consente la scrittura, viene scaricata una copia e segnalato che l'originale non è stato modificato.
- L'AI riceve la domanda e il contesto selezionato: PDF attivo (pagine visibili e margine di una pagina) e, solo se abilitato, fino a 4.000 caratteri recenti del terminale. L'anteprima è mostrata prima dell'invio.
- Il terminale è escluso dal contesto AI per impostazione iniziale. Password, chiavi e token comuni vengono oscurati; controlla comunque l'anteprima e non includere segreti.
- Le modalità dell'assistente: «Solo lettura» offre solo `read_pdf`, `web_search` e `web_fetch` e nessun comando; «Assistito» esegue comandi solo dopo la tua conferma; «Libero arbitrio» li esegue senza conferma. Blocchi shell espliciti offrono Copia e Inserisci; Inserisci accetta una sola riga e non invia Enter.

## Limiti MVP

- SSH con password usa il prompt interattivo di OpenSSH nel terminale; non richiede `sshpass`.
- I container devono essere già in esecuzione e contenere `/bin/sh`; ShellDesk non avvia container.
- PDF scansionati non hanno OCR. Senza testo estraibile l'assistente dichiara il limite.
- L'editor apre solo i formati testuali comuni in UTF-8 e rifiuta file oltre 2 MiB o schede oltre il limite totale di 10 documenti.
- Le modifiche non salvate restano in memoria; chiudendo una scheda viene chiesta conferma. Salva prima di lasciare la workspace: il plugin non può bloccare in modo affidabile la navigazione interna dell'host. I file testuali vanno selezionati di nuovo dopo un riavvio.
- La selezione di testo nel viewer PDF non è esposta all'assistente; i file testuali non entrano nel contesto AI.
- La conversazione AI non viene ripristinata dopo uscita dalla workspace o riavvio backend; le sessioni PTY non sopravvivono a un riavvio del backend.
- Non esiste un'azione AI “Esegui”; i comandi suggeriti si copiano o inseriscono senza invio.

## Sviluppo

```bash
npm install
npm run typecheck
npm test
npm run build
```

Il build produce `dist/`, include il worker PDF.js locale e `node-pty` con l'addon nativo della piattaforma/ABI di build. Crea un bundle distinto su ciascun sistema target (Windows, macOS e Linux) usando la stessa versione/ABI Node del backend LearnHarness di destinazione; non distribuire l'addon nativo compilato su un sistema agli altri. Verifica una sessione PTY reale sul sistema di destinazione.
