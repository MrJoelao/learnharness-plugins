# Risoluzione problemi

## Docker

- **`docker` non trovato:** installa Docker CLI sul backend host e assicurati che sia nel `PATH` del processo LearnHarness.
- **Permesso negato sul socket:** assegna al servizio un accesso deliberato al daemon. Il gruppo `docker` può equivalere a root.
- **Connessione TCP bloccata:** configura un Docker context con TLS e selezionalo nel profilo. Vale anche per un `DOCKER_HOST` TCP senza `DOCKER_TLS_VERIFY`.
- **Nessun container disponibile:** avvia manualmente un container compatibile; ShellDesk non avvia container fermi.
- **Shell non trovata:** l'immagine deve contenere `/bin/sh`; il terminale mostra l'errore restituito da `docker exec`.
- **Cronologia Docker con frecce:** ShellDesk usa Bash quando presente. Se manca, ripiega su `sh`; nelle immagini basate su Dash le frecce non richiamano la cronologia. Aggiungi Bash all'immagine se ti serve questa funzione.

## SSH

- **Fingerprint cambiato:** verifica la nuova fingerprint tramite una fonte affidabile. Se è corretta, premi “Connetti” sul profilo, poi “Verifica connessione” e “Accetta nuova chiave e connetti”.
- **“Incomplete SSH host key scan”:** il server non ha restituito la chiave necessaria al confronto. Riprova. Se persiste (per esempio il server ha rimosso quel tipo di chiave), verifica con l'amministratore, elimina il profilo e ricrealo.
- **Password SSH:** il test verifica la chiave host; OpenSSH chiede la password nel terminale interattivo. Non serve installare `sshpass`.
- **Chiave non accettata:** verifica percorso dal punto di vista dell'utente backend, permessi del file e configurazione OpenSSH. Se la chiave ha una passphrase, il test richiede che sia caricata in ssh-agent (`ssh-add`); il terminale la chiede direttamente.
- **Timeout/host irraggiungibile:** controlla rete, porta e firewall. Per un alias di `~/.ssh/config` controlla l'indirizzo effettivo con `ssh -G utente@alias`.
- **Errore "through ProxyJump/ProxyCommand":** la verifica passa per i jump host senza poter rispondere a domande. Collegati una volta al jump host da un terminale per salvarne la chiave in `known_hosts` e carica la sua chiave privata in ssh-agent (`ssh-add`).

## PDF e assistente

- **PDF non riaperto automaticamente:** selezionalo dal messaggio di ripristino; il contenuto non viene copiato nello storage.
- **Nessun testo per l'assistente:** il documento può essere una scansione. OCR non è incluso.
- **Worker PDF non trovato:** reinstalla il bundle completo; `pdf.worker.min.mjs` deve restare accanto a `main.js`.
- **Avviso «Nessun modello AI disponibile» sopra il composer:** configura provider, credenziali e modello in LearnHarness. Tornando alla finestra ShellDesk ricontrolla da solo; altrimenti premi «Ricontrolla». Finché l'avviso resta, l'invio è bloccato.
- **Avviso «Catalogo modelli non disponibile» o «Assistente non disponibile»:** premi «Riprova» nell'avviso. Se torna, riavvia LearnHarness.
- **Risposta non riuscita:** leggi titolo e suggerimento nel riquadro sotto il turno e apri «Dettagli» per il messaggio del provider. Chiave o accesso non validi: correggi la chiave nelle impostazioni di LearnHarness. Credito esaurito: controlla l'account del provider. Limite di richieste: attendi o cambia modello. Conversazione troppo lunga: «Cancella chat» o un modello con più contesto. «Risposta non riuscita» generica significa che il messaggio non corrisponde a nessuna causa nota: «Copia dettagli» lo copia per una segnalazione.
- **«Riprova» assente:** l'errore non si risolve riprovando (chiave, credito, contesto troppo lungo) oppure la risposta si è fermata mentre uno strumento era in esecuzione o è fallita dopo averne usato uno, e ripeterla rifarebbe un'azione già eseguita. Scrivi un nuovo messaggio o usa «Cancella chat». Anche una riga «Non posso ripetere questa risposta» sopra il composer vuol dire questo.
- **«Prova un altro modello» al posto di «Riprova»:** lo stesso errore si è ripetuto due volte sullo stesso modello. «Riprova» resta disponibile come pulsante secondario.
- **Messaggio non partito:** la riga sopra il composer dice il motivo e il testo è tornato nel composer. Se dice «Non posso riprovare ora», attendi la fine della risposta o rispondi alla conferma in sospeso.
- **L'assistente non vede il terminale:** abilita esplicitamente “Output terminale recente” e controlla l'anteprima.

## Terminale e packaging

- **`node-pty` non disponibile:** ricostruisci ShellDesk sul sistema target (Windows, macOS o Linux) con la stessa versione/ABI Node del backend. Il build include l'addon nativo presente nell'ambiente di build e non è trasferibile tra sistemi operativi o architetture.
- **Sessione persa dopo aver chiuso LearnHarness:** previsto; le sessioni restano attive solo finché il backend è in esecuzione.
- **`Timeout, server … not responding`:** la connessione SSH è caduta (rete o standby). Premi Disconnect e riconnettiti.
- **Inserimento comando disabilitato:** verifica che la sessione sia pronta e non sia cambiata dopo la domanda. Snippet multilinea vanno copiati, non inseriti.
