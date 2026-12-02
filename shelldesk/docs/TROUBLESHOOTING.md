# Risoluzione problemi

## Docker

- **`docker` non trovato:** installa Docker CLI sul backend host e assicurati che sia nel `PATH` del processo LearnHarness.
- **Permesso negato sul socket:** assegna al servizio un accesso deliberato al daemon. Il gruppo `docker` può equivalere a root.
- **Connessione TCP bloccata:** configura un Docker context con TLS e selezionalo nel profilo.
- **Nessun container disponibile:** avvia manualmente un container compatibile; ShellDesk non avvia container fermi.
- **Shell non trovata:** l'immagine deve contenere `/bin/sh`; il terminale mostra l'errore restituito da `docker exec`.
- **Cronologia Docker con frecce:** ShellDesk usa Bash quando presente. Se manca, ripiega su `sh`; nelle immagini basate su Dash le frecce non richiamano la cronologia. Aggiungi Bash all'immagine se ti serve questa funzione.

## SSH

- **Fingerprint cambiato:** verifica la nuova fingerprint tramite una fonte affidabile. Se è corretta, usa “Trust new key and connect” nel dialogo SSH per aggiornare il profilo.
- **Password SSH:** il test verifica la chiave host; OpenSSH chiede la password nel terminale interattivo. Non serve installare `sshpass`.
- **Chiave non accettata:** verifica percorso dal punto di vista dell'utente backend, permessi del file e configurazione OpenSSH.
- **Timeout/host irraggiungibile:** controlla rete, porta, firewall e `~/.ssh/config` dell'utente backend.

## PDF e assistente

- **PDF non riaperto automaticamente:** selezionalo dal messaggio di ripristino; il contenuto non viene copiato nello storage.
- **Nessun testo per l'assistente:** il documento può essere una scansione. OCR non è incluso.
- **Worker PDF non trovato:** reinstalla il bundle completo; `pdf.worker.min.mjs` deve restare accanto a `main.js`.
- **Nessun modello disponibile:** configura provider, credenziali e modello in LearnHarness, poi riapri la workspace.
- **L'assistente non vede il terminale:** abilita esplicitamente “Output terminale recente” e controlla l'anteprima.

## Terminale e packaging

- **`node-pty` non disponibile:** ricostruisci ShellDesk sul sistema target (Windows, macOS o Linux) con la stessa versione/ABI Node del backend. Il build include l'addon nativo presente nell'ambiente di build e non è trasferibile tra sistemi operativi o architetture.
- **Sessione terminata all'uscita workspace:** previsto; le sessioni non persistono.
- **Inserimento comando disabilitato:** verifica che la sessione sia pronta e non sia cambiata dopo la domanda. Snippet multilinea vanno copiati, non inseriti.
