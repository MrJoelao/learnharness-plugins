# ShellDesk

ShellDesk è un plugin per LearnHarness che combina connessioni Docker/SSH, un terminale Linux reale, un viewer PDF a schede e un assistente AI con strumenti, tre modalità di permesso (solo lettura, comandi con conferma, comandi autonomi) e tre modalità didattiche (Tutor Socratico, Scaffolding Progressivo, Co-pilota Operativo).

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

## Intelligenza contestuale e proattività leggera

- **Episodi del terminale.** Il pannello terminale tiene, per ogni sessione, gli ultimi 25 comandi come episodi strutturati: comando, directory, codice di uscita, orari e un estratto dell'output (fino a 2.000 caratteri) con le credenziali oscurate. Con «Includi l’output recente del terminale» attivo, l'AI riceve questi episodi (al massimo 4.000 caratteri, i più recenti prima di tutto) invece della coda grezza; se non ci sono episodi si torna alla coda grezza.
- **Integrazione shell.** Gli episodi sono precisi quando la shell emette le sequenze OSC 133 (o OSC 633 di VS Code); OSC 7 fornisce la directory corrente. Senza OSC 133 ShellDesk ricostruisce i comandi dai tasti premuti: i codici di uscita restano sconosciuti e l'anteprima lo segnala. Ciò che digiti dopo un prompt di password o passphrase non viene registrato come comando. Esempio minimo per bash ≥ 4.4 in `~/.bashrc` sul target:

  ```bash
  PS1='\[\e]133;A\a\]'"$PS1"'\[\e]133;B\a\]'
  PS0='\[\e]133;C\a\]'
  PROMPT_COMMAND='printf "\e]133;D;%s\a" "$?"'"${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
  ```

- **Suggerimenti proattivi.** Se nel terminale lo stesso problema si ripete (3 comandi falliti di fila, lo stesso comando fallito due volte senza un successo in mezzo, o lo stesso errore noto come `Permission denied` o `command not found` in più comandi recenti), sopra il composer compare una pillola «Chiedi un indizio». Il rilevamento è locale e deterministico, non chiama l'AI e guarda solo gli ultimi 5 minuti. Il messaggio parte solo cliccando la pillola e segue la modalità didattica attiva; × la nasconde, e lo stesso segnale non ricompare per 10 minuti. La pillola sparisce da sola quando un comando torna a riuscire. L'opzione «Suggerimenti proattivi» è attiva per impostazione iniziale in «Solo lettura» e «Assistito», spenta in «Libero arbitrio»; una scelta esplicita prevale sempre.
- **Contesto dell'ambiente.** Al primo invio per workspace, profilo e container, il backend esegue sul target uno script fisso di sola lettura (`uname`, `/etc/os-release`, `$SHELL`, presenza di `ss`, `ip`, `curl`, `docker`, `git`, `python3`, `node`, `ssh`) e aggiunge un riepilogo breve alle istruzioni dell'assistente. L'invio aspetta al massimo 2,5 secondi, poi prosegue senza. Un risultato riuscito resta in cache finché il backend è attivo; un errore viene ritentato dopo 60 secondi.
- **Output lunghi.** Se l'output di `exec_command` supera 8.000 caratteri, viene oscurato e riassunto da un modello economico (slot «cheap» di LearnHarness) con errori chiave, righe rilevanti e coda finale; senza modello economico o con un risultato non valido viene troncato al centro. Lo stesso slot, se presente, struttura anche il riepilogo dell'ambiente; altrimenti lo fa un parser locale.

## Apprendimento attivo

Sotto la conversazione dell'assistente ci sono le sezioni di studio: «Proponi sfida pratica», «Profilo di studio», «Flashcard» e «Laboratorio guasto».

- **Profilo di studio.** Ogni workspace ha il suo profilo: concetti «In pratica» e «Padroneggiati», fraintendimenti e verifiche pratiche con esito e tentativi. Si aggiorna da solo dopo le verifiche e quando risolvi un errore ricorrente nel terminale; un concetto diventa «padroneggiato» solo dopo almeno due aggiornamenti distinti che lo riguardano, l'ultimo con esito positivo. «Azzera» (da premere due volte per confermare) cancella il profilo della workspace corrente; le flashcard salvate restano.
- **Contesto LearnHarness.** Con l'opzione «Includi il profilo di studio» attiva (predefinita), ogni domanda all'assistente include un riepilogo di al massimo 1.500 caratteri: argomenti che hai studiato in LearnHarness, possibili lacune, sessioni recenti e il tuo profilo. Le lacune sono stime (argomento visto in una sola sessione, problema rimasto aperto), non un voto di padronanza. L'anteprima «Contesto attivo» mostra la fonte prima dell'invio; spegnendo l'opzione il riepilogo non viene inviato. ShellDesk legge i dati di LearnHarness ma non li modifica mai.
- **Lab Check e «Verifica».** «Proponi sfida pratica» chiede all'assistente un esercizio: compare una scheda con obiettivo, comando di verifica e suggerimenti nascosti. Quando hai finito premi **Verifica**: il comando gira sul target connesso e ti dice se l'obiettivo è raggiunto; se non lo è vedi solo un suggerimento, mai la soluzione. Se è l'assistente a chiedere di verificare, la scheda mostra «Approva verifica» e «Rifiuta», in qualunque modalità di permesso. Si eseguono solo comandi di sola lettura (`test`, `ls`, `stat`, `grep`, `getent`, `netstat`…), con un limite di 10 secondi; un comando che potrebbe modificare qualcosa viene rifiutato.
- **Flashcard.** Dopo una verifica superata compare «Verifica superata · Crea flashcard»; puoi anche scrivere un argomento e premere «Crea flashcard». Il modello economico prepara da 1 a 3 bozze che puoi modificare o escludere: nulla viene salvato finché non premi **Salva**. Dopo il salvataggio «Copia Markdown» copia l'intero mazzo. I file sono nella cartella dati del plugin, `flashcards/<id-workspace>.json` e `flashcards/<id-workspace>.md` (formato Q/A adatto all'import in Anki). Senza modello economico configurato le flashcard non si possono generare.
- **Laboratori guasti.** Container Docker usa e getta con un problema da risolvere: «Script che non parte» (permessi), «Servizio sulla porta sbagliata» (porta 8080), «Comando non trovato nel PATH» e «Nome host risolto male» (`/etc/hosts`). Servono Docker installato e avviato sul backend host e l'immagine `alpine:3.20` scaricabile (al primo avvio viene scaricata se manca). **Avvia** crea il container, apre lì il terminale e indirizza l'assistente al container; **Reset** lo ricrea da zero; **Distruggi** lo rimuove e ripristina la connessione precedente. La scheda dello scenario ha suggerimenti progressivi e il pulsante Verifica. Il container non ha rete, ha limiti di memoria, CPU e processi, e viene rimosso anche quando lasci la workspace o disattivi il plugin. Senza Docker la sezione mostra «Docker non disponibile» con il motivo e i pulsanti restano disattivati; il resto di ShellDesk funziona normalmente.

## Dati e sicurezza

- Le password SSH vengono richieste interattivamente nel terminale e non vengono salvate. Le chiavi private restano nei percorsi locali e il plugin non ne legge né copia il contenuto.
- Il fingerprint host SSH viene mostrato al primo uso; un fingerprint diverso da quello salvato blocca la connessione.
- Connessioni Docker TCP dirette sono bloccate, anche tramite `DOCKER_HOST` senza `DOCKER_TLS_VERIFY`. Per un daemon remoto seleziona un context Docker configurato con TLS e verifica la configurazione del context prima dell'uso.
- L'accesso al socket o al gruppo `docker` può equivalere a privilegi root sull'host. Concedi al plugin accesso solo agli ambienti di cui ti fidi.
- I PDF aperti vengono salvati per impostazione iniziale in una cache IndexedDB locale al profilo dell'app, così schede, pagina e zoom si ripristinano al riavvio. La cache non viene inviata al backend e non è cifrata dal plugin. L'opzione "Ripristina i PDF aperti all’avvio" nelle impostazioni è disattivabile; spegnendola, ShellDesk elimina le copie salvate. I file testuali non vengono memorizzati dopo la chiusura della workspace.
- L'apertura dei file usa il selettore standard del sistema. Al salvataggio dei file testuali, ShellDesk propone il nome originale come destinazione: seleziona il file originale se vuoi sostituirlo. Se il runtime non consente la scrittura, viene scaricata una copia e segnalato che l'originale non è stato modificato.
- L'AI riceve la domanda e il contesto selezionato: il documento attivo e, solo se abilitato, fino a 4.000 caratteri recenti del terminale. Per un PDF sono le pagine visibili con un margine di una pagina; per un file di testo aperto nell'editor è il contenuto corrente, comprese le modifiche non salvate, fino a 18.000 caratteri e con le credenziali comuni oscurate. Entrambi seguono l'opzione «Includi il PDF attivo». L'anteprima «Contesto attivo» mostra prima dell'invio cosa verrà inviato.
- I file sensibili si aprono nell'editor ma non vengono mai inviati all'AI: `.env`, `.env.*`, `.envrc` e i file `*.env`, `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `kubeconfig`, chiavi SSH `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519` (anche con suffisso), estensioni `.pem`, `.key`, `.p12`, `.pfx`, `.tfvars`, `.tfstate`, `.kdbx`, `.keystore`; il controllo usa solo il nome base del percorso, quindi anche `config/.npmrc` è escluso. Nomi che contengono la parola intera `secret`, `password`, `passwd`, `token`, `key` o `credential` (anche al plurale; `keyboard.md` resta incluso) e file che contengono un'intestazione di chiave privata PEM. L'anteprima del contesto segnala l'esclusione.
- Il terminale è escluso dal contesto AI per impostazione iniziale. Password, chiavi e token comuni, credenziali negli URL (`schema://utente:[REDACTED]@host`) e blocchi di chiave privata PEM vengono oscurati; controlla comunque l'anteprima e non includere segreti.
- Le modalità di permesso: «Solo lettura» offre solo `read_pdf`, `web_search` e `web_fetch` e nessun comando; «Assistito» aggiunge `exec_command` sul target connesso solo dopo la tua conferma; «Libero arbitrio» lo esegue senza conferma. Le chiamate agli strumenti compaiono nella conversazione come dettagli espandibili, con argomenti e output oscurati e troncati. Ogni workspace ha la propria sessione assistente e usa solo la propria connessione, il proprio PDF e il proprio container. Blocchi shell espliciti offrono Copia e Inserisci; Inserisci accetta una sola riga e non invia Enter.
- Le modalità didattiche si scelgono dal chip accanto a modello e ragionamento nel composer. «Tutor Socratico» (predefinita) guida con domande e piccoli esperimenti nel terminale e non dà il comando completo finché non lo chiedi esplicitamente o non hai già provato più volte; «Scaffolding Progressivo» fornisce uno scheletro con parti da completare o passi numerati e verifica la comprensione a ogni passo; «Co-pilota Operativo» risponde direttamente con comandi e debug. In Socratico e Scaffolding l'assistente non esegue la soluzione finale al posto tuo, anche se la modalità di permesso consente `exec_command`, salvo richiesta esplicita.
- Modalità di permesso, modalità didattica e prompt di sistema si salvano nelle impostazioni del plugin e nello stato della workspace.

## Limiti

- SSH con password usa il prompt interattivo di OpenSSH nel terminale; non richiede `sshpass`.
- I container devono essere già in esecuzione e contenere `/bin/sh`; ShellDesk non avvia container.
- PDF scansionati non hanno OCR. Senza testo estraibile l'assistente dichiara il limite.
- L'editor apre solo i formati testuali comuni in UTF-8 e rifiuta file oltre 2 MiB o schede oltre il limite totale di 10 documenti.
- Le modifiche non salvate restano in memoria; chiudendo una scheda viene chiesta conferma. Salva prima di lasciare la workspace: il plugin non può bloccare in modo affidabile la navigazione interna dell'host. I file testuali vanno selezionati di nuovo dopo un riavvio.
- La selezione di testo nel viewer PDF non è esposta all'assistente. Il file di testo attivo entra nel contesto solo all'invio: non esiste uno strumento `read_active_document`.
- Il backend legge le impostazioni globali dell'assistente: la modalità didattica o di permesso salvata in una workspace si applica quando viene scritta nelle impostazioni globali, per esempio riselezionandola.
- Senza OSC 133 il testo dei comandi è ricostruito dai tasti: con cronologia, completamento con Tab o modifiche a metà riga può essere impreciso, e i suggerimenti si basano solo sugli errori ricorrenti nell'output.
- La pillola dei suggerimenti si aggiorna circa una volta al secondo. L'interfaccia di pillola e anteprima non ha test automatici.
- La sonda dell'ambiente non riceve il segnale di annullamento: annullare una risposta non la interrompe, ma l'invio non la aspetta oltre 2,5 secondi.
- La conversazione AI non viene ripristinata dopo uscita dalla workspace o riavvio backend; le sessioni PTY non sopravvivono a un riavvio del backend.
- Profilo di studio e flashcard derivano anche dall'output del terminale: l'oscuramento delle credenziali segue schemi comuni e può non riconoscere ogni segreto. Controlla il profilo e azzeralo se serve.
- Un laboratorio sostituisce la connessione della workspace finché è attivo; lasciare la workspace lo distrugge e non viene ripristinato al ritorno. Le flashcard non vengono proposte in automatico dopo un errore risolto: usa «Crea flashcard».
- I blocchi shell nelle risposte non hanno un pulsante “Esegui”: si copiano o inseriscono senza invio. Solo l'assistente può eseguire comandi, tramite `exec_command` e secondo la modalità di permesso.

## Sviluppo

```bash
npm install
npm run typecheck
npm test
npm run build
```

Il build produce `dist/`, include il worker PDF.js locale e `node-pty` con l'addon nativo della piattaforma/ABI di build. Crea un bundle distinto su ciascun sistema target (Windows, macOS e Linux) usando la stessa versione/ABI Node del backend LearnHarness di destinazione; non distribuire l'addon nativo compilato su un sistema agli altri. Verifica una sessione PTY reale sul sistema di destinazione.
