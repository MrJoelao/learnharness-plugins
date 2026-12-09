# ShellDesk

ShellDesk è un plugin per LearnHarness che combina connessioni Docker/SSH, un terminale Linux reale, un viewer PDF a schede e un assistente AI con strumenti, tre modalità di permesso (solo lettura, comandi con conferma, comandi autonomi) e due modalità didattiche (Tutor e Diretto).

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
4. Il pannello AI resta a fianco e il terminale è flottante sopra la workspace. Invia una domanda dopo aver controllato il chip «Contesto» sotto il composer: indica cosa verrà inviato e, se lo apri, mostra fonti e avvisi.

Nascondere o ridurre il pannello terminale non chiude la shell, e nemmeno uscire dalla workspace o chiudere la finestra: riaprendola ritrovi la stessa sessione con l'output recente. La terminano **Disconnect** e l'eliminazione del profilo (Disconnect solo nella workspace corrente; l'eliminazione del profilo in tutte le workspace), la riapertura dopo aver modificato host, porta, utente, endpoint o contesto del profilo, la chiusura di LearnHarness (su Windows e Linux chiudere l'ultima finestra chiude l'app) e la disattivazione del plugin. Una sessione SSH che non risponde per circa 90 secondi, per esempio dopo lo standby, viene segnalata come terminata.

## Intelligenza contestuale e proattività leggera

- **Episodi del terminale.** Il pannello terminale tiene, per ogni sessione, gli ultimi 25 comandi come episodi strutturati: comando, directory, codice di uscita, orari e un estratto dell'output (fino a 2.000 caratteri) con le credenziali oscurate. Con «Includi l’output recente del terminale» attivo, l'AI riceve questi episodi (al massimo 4.000 caratteri, i più recenti prima di tutto) invece della coda grezza; se non ci sono episodi si torna alla coda grezza.
- **Codici di uscita.** Nei container Docker e nel terminale locale (non su Windows), quando la shell è bash, ShellDesk imposta `PROMPT_COMMAND` in modo che bash comunichi il codice di uscita di ogni comando (sequenza OSC 133;D). Non devi modificare `~/.bashrc`. Il testo del comando viene ricostruito dai tasti premuti. Su SSH e con shell diverse da bash il codice di uscita resta sconosciuto, e l'anteprima del contesto lo segnala. Se la shell del target emette già le sequenze OSC 133 complete (o OSC 633 di VS Code), ShellDesk le usa anche per il testo del comando; OSC 7 fornisce la directory corrente. Ciò che digiti dopo un prompt di password o passphrase non viene registrato come comando.
- **Suggerimenti proattivi.** Se nel terminale lo stesso problema si ripete (3 comandi falliti di fila, lo stesso comando fallito due volte senza un successo in mezzo, o lo stesso errore noto come `Permission denied` o `command not found` in più comandi recenti), sopra il composer compare una pillola «Chiedi un indizio». Il rilevamento è locale e deterministico, non chiama l'AI e guarda solo gli ultimi 5 minuti. Il messaggio parte solo cliccando la pillola e segue la modalità didattica attiva. Il clic allega a quella sola domanda il comando che non riesce, con il suo output, anche se «Includi l'output recente del terminale» è spento. Con il pannello AI chiuso, un pallino sul pulsante dell'assistente indica che c'è un suggerimento: il clic apre il pannello e non invia nulla. × nasconde la pillola, e lo stesso segnale non ricompare per 10 minuti. La pillola sparisce da sola quando un comando torna a riuscire. L'opzione «Suggerimenti proattivi» è attiva per impostazione iniziale in «Solo lettura» e «Assistito», spenta in «Libero arbitrio»; una scelta esplicita prevale sempre.
- **Contesto dell'ambiente.** Al primo invio per workspace, profilo e container, il backend esegue sul target uno script fisso di sola lettura (`uname`, `/etc/os-release`, `$SHELL`, presenza di `ss`, `ip`, `curl`, `docker`, `git`, `python3`, `node`, `ssh` e dei comandi usati dalle verifiche pratiche) e aggiunge un riepilogo breve alle istruzioni dell'assistente. L'invio aspetta al massimo 2,5 secondi, poi prosegue senza. Un risultato riuscito resta in cache finché il backend è attivo; un errore viene ritentato dopo 60 secondi.
- **Output lunghi.** Se l'output di `exec_command` supera 8.000 caratteri, viene oscurato e riassunto da un modello economico (slot «cheap» di LearnHarness) con errori chiave, righe rilevanti e coda finale; senza modello economico o con un risultato non valido viene troncato al centro. Il riepilogo dell'ambiente invece lo produce sempre un parser locale, senza modello.

## Apprendimento attivo

Si impara dalla chat: chiedi all'assistente una sfida pratica o una spiegazione. Non ci sono pannelli separati sotto la conversazione.

- **Lab Check e «Verifica».** Chiedi in chat una sfida pratica: l'assistente propone un esercizio e subito dopo il suo messaggio compare una scheda con obiettivo, comando di verifica e suggerimenti nascosti. Quando hai finito premi **Verifica**: il comando gira sul target connesso e la scheda mostra l'esito; se l'obiettivo non è raggiunto vedi solo un suggerimento, mai la soluzione. Se l'assistente non sta già rispondendo, l'esito gli arriva come tuo breve messaggio (per esempio «Ho eseguito la verifica «…»: non ancora superata») e la conversazione prosegue da lì. L'assistente non può avviare una verifica da solo. Le schede sono salvate con la conversazione e spariscono con «Cancella chat». Si eseguono solo comandi di sola lettura (`test`, `ls`, `stat`, `grep`, `getent`, `netstat`…), con un limite di 10 secondi; un comando che potrebbe modificare qualcosa viene rifiutato. Funziona su qualunque container che abbia `sh`; se sul target manca lo strumento usato dalla verifica, la scheda lo segnala come non disponibile invece di dare la verifica per fallita.
- **Profilo di studio.** Ogni workspace ha il suo profilo: l'elenco delle verifiche pratiche con titolo, esito, numero di tentativi e data dell'ultimo tentativo. Si aggiorna solo quando una verifica dà un esito: un errore di esecuzione, uno strumento mancante o un comando rifiutato non contano. Con l'opzione «Includi il profilo di studio» attiva (predefinita) l'assistente riceve con ogni domanda un riepilogo delle verifiche più recenti; aprendo il chip «Contesto» vedi le righe inviate. Nelle impostazioni del plugin, «Azzera profilo di studio» (con conferma) cancella i profili di tutte le workspace.

## Dati e sicurezza

- Le password SSH vengono richieste interattivamente nel terminale e non vengono salvate. Le chiavi private restano nei percorsi locali e il plugin non ne legge né copia il contenuto.
- Il fingerprint host SSH viene mostrato al primo uso; un fingerprint diverso da quello salvato blocca la connessione.
- Connessioni Docker TCP dirette sono bloccate, anche tramite `DOCKER_HOST` senza `DOCKER_TLS_VERIFY`. Per un daemon remoto seleziona un context Docker configurato con TLS e verifica la configurazione del context prima dell'uso. Un host remoto raggiungibile via SSH funziona con un context SSH: `docker context create <nome> --docker host=ssh://utente@host`, poi indica `<nome>` come context nel profilo Docker. In questo caso la connessione SSH la apre la CLI Docker: l'host deve già essere in `~/.ssh/known_hosts` e l'accesso deve funzionare senza password (chiave o ssh-agent).
- L'accesso al socket o al gruppo `docker` può equivalere a privilegi root sull'host. Concedi al plugin accesso solo agli ambienti di cui ti fidi.
- I PDF aperti vengono salvati per impostazione iniziale in una cache IndexedDB locale al profilo dell'app, così schede, pagina e zoom si ripristinano al riavvio. La cache non viene inviata al backend e non è cifrata dal plugin. L'opzione "Ripristina i PDF aperti all’avvio" nelle impostazioni è disattivabile; spegnendola, ShellDesk elimina le copie salvate. I file testuali non vengono memorizzati dopo la chiusura della workspace.
- L'apertura dei file usa il selettore standard del sistema. Al salvataggio dei file testuali, ShellDesk propone il nome originale come destinazione: seleziona il file originale se vuoi sostituirlo. Se il runtime non consente la scrittura, viene scaricata una copia e segnalato che l'originale non è stato modificato.
- L'AI riceve la domanda e il contesto selezionato: il documento attivo e, solo se abilitato, fino a 4.000 caratteri recenti del terminale. Per un PDF sono le pagine visibili con un margine di una pagina; per un file di testo aperto nell'editor è il contenuto corrente, comprese le modifiche non salvate, fino a 18.000 caratteri e con le credenziali comuni oscurate. Entrambi seguono l'opzione «Includi il PDF attivo». Il chip «Contesto» sotto il composer mostra prima dell'invio cosa verrà inviato; aprendolo si vedono fonti e avvisi.
- I file sensibili si aprono nell'editor ma non vengono mai inviati all'AI: `.env`, `.env.*`, `.envrc` e i file `*.env`, `.npmrc`, `.netrc`, `.pgpass`, `.pypirc`, `.htpasswd`, `kubeconfig`, chiavi SSH `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519` (anche con suffisso), estensioni `.pem`, `.key`, `.p12`, `.pfx`, `.tfvars`, `.tfstate`, `.kdbx`, `.keystore`; il controllo usa solo il nome base del percorso, quindi anche `config/.npmrc` è escluso. Nomi che contengono la parola intera `secret`, `password`, `passwd`, `token`, `key` o `credential` (anche al plurale; `keyboard.md` resta incluso) e file che contengono un'intestazione di chiave privata PEM. L'anteprima del contesto segnala l'esclusione.
- Il terminale è escluso dal contesto AI per impostazione iniziale. Password, chiavi e token comuni, credenziali negli URL (`schema://utente:[REDACTED]@host`) e blocchi di chiave privata PEM vengono oscurati; controlla comunque l'anteprima e non includere segreti.
- Le modalità di permesso: «Solo lettura» offre solo `read_pdf`, `web_search` e `web_fetch` e nessun comando; «Assistito» aggiunge `exec_command` sul target connesso solo dopo la tua conferma; «Libero arbitrio» lo esegue senza conferma. Le chiamate agli strumenti compaiono nella conversazione come dettagli espandibili, con argomenti e output oscurati e troncati. Ogni workspace ha la propria sessione assistente e usa solo la propria connessione, il proprio PDF e il proprio container. Blocchi shell espliciti offrono Copia e Inserisci; Inserisci accetta una sola riga e non invia Enter.
- Le modalità didattiche si scelgono dal chip accanto a modello e ragionamento nel composer. «Tutor» (predefinita) guida con domande e piccoli esperimenti nel terminale, per i compiti in più passi può dare uno scheletro con parti da completare, e non dà il comando completo finché non lo chiedi esplicitamente o non hai già provato più volte; «Diretto» risponde subito con comandi e debug. In Tutor l'assistente non esegue la soluzione finale al posto tuo, anche se la modalità di permesso consente `exec_command`, salvo richiesta esplicita.
- Modalità di permesso, modalità didattica e prompt di sistema si salvano nelle impostazioni del plugin e nello stato della workspace.

## Limiti

- SSH con password usa il prompt interattivo di OpenSSH nel terminale; non richiede `sshpass`. Lab Check, il contesto dell'ambiente ed `exec_command` riusano la connessione del terminale SSH (multiplexing di OpenSSH): con un profilo a password funzionano solo mentre il terminale SSH di quella connessione è aperto e hai già fatto il login. Su Windows OpenSSH non supporta il multiplexing, quindi serve una chiave o ssh-agent.
- I container devono essere già in esecuzione e contenere `/bin/sh`; ShellDesk non avvia container.
- PDF scansionati non hanno OCR. Senza testo estraibile l'assistente dichiara il limite.
- L'editor apre solo i formati testuali comuni in UTF-8 e rifiuta file oltre 2 MiB o schede oltre il limite totale di 10 documenti.
- Le modifiche non salvate restano in memoria; chiudendo una scheda viene chiesta conferma. Salva prima di lasciare la workspace: il plugin non può bloccare in modo affidabile la navigazione interna dell'host. I file testuali vanno selezionati di nuovo dopo un riavvio.
- La selezione di testo nel viewer PDF non è esposta all'assistente. Il file di testo attivo entra nel contesto solo all'invio: non esiste uno strumento `read_active_document`.
- Il backend legge le impostazioni globali dell'assistente: la modalità didattica o di permesso salvata in una workspace si applica quando viene scritta nelle impostazioni globali, per esempio riselezionandola.
- Senza le sequenze OSC 133 complete il testo dei comandi è ricostruito dai tasti: con cronologia, completamento con Tab o modifiche a metà riga può essere impreciso. Su SSH e con shell diverse da bash manca anche il codice di uscita, quindi i suggerimenti si basano solo sugli errori ricorrenti nell'output.
- In bash locale e su Docker ShellDesk legge il codice di uscita da una sequenza `OSC 133;D` che inserisce tramite `PROMPT_COMMAND`. Un programma che stampa la stessa sequenza, per esempio `cat` di un file preparato apposta, può chiudere un comando in anticipo con un codice sbagliato: cambiano solo i dati sui comandi mostrati all'assistente. La variabile è esportata, quindi compare in `env` e passa alle shell bash annidate (`bash`, `su`, `sudo -E`), e crea la variabile di shell `__lh_ec`. Se il tuo `.bashrc` sovrascrive `PROMPT_COMMAND`, i codici di uscita tornano sconosciuti.
- L'interfaccia di pillola e chip del contesto non ha test automatici.
- La sonda dell'ambiente non riceve il segnale di annullamento: annullare una risposta non la interrompe, ma l'invio non la aspetta oltre 2,5 secondi.
- La conversazione AI viene ripristinata dopo l'uscita dalla workspace e dopo un riavvio del backend. Un riavvio interrompe però la risposta in corso, e le sessioni PTY non gli sopravvivono.
- I titoli delle verifiche nel profilo li scrive l'assistente: l'oscuramento delle credenziali segue schemi comuni e può non riconoscere ogni segreto. Controlla il profilo nel chip «Contesto» e azzeralo se serve.
- I blocchi shell nelle risposte non hanno un pulsante “Esegui”: si copiano o inseriscono senza invio. Solo l'assistente può eseguire comandi, tramite `exec_command` e secondo la modalità di permesso.

## Sviluppo

```bash
npm install
npm run typecheck
npm test
npm run build
```

Il build produce `dist/`, include il worker PDF.js locale e `node-pty` con l'addon nativo della piattaforma/ABI di build. Crea un bundle distinto su ciascun sistema target (Windows, macOS e Linux) usando la stessa versione/ABI Node del backend LearnHarness di destinazione; non distribuire l'addon nativo compilato su un sistema agli altri. Verifica una sessione PTY reale sul sistema di destinazione.
