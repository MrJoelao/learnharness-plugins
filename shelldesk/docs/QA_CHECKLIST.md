# Checklist QA ShellDesk

I test unitari coprono logica pura e input di sicurezza. Le verifiche che richiedono daemon Docker, host SSH o UI LearnHarness vanno eseguite manualmente in uno staging autorizzato.

## Connessione e terminale

- [ ] Docker locale: test socket, elenco container, selezione, input/output TTY, resize e chiusura.
- [ ] Docker remoto: context TLS riuscito; endpoint TCP diretto rifiutato; certificati non validi rifiutati dal daemon.
- [ ] Container con `/bin/sh`; immagine senza shell mostra errore esplicito.
- [ ] Container con Bash: frecce su/giù richiamano la cronologia; senza Bash viene mostrato il limite e si avvia `sh`.
- [ ] SSH con chiave: fingerprint, PTY, resize e disconnessione.
- [ ] SSH tramite alias di `~/.ssh/config` con `ProxyJump`: verifica, terminale, e errore leggibile se il jump host non è in `known_hosts`.
- [ ] Fingerprint SSH modificato blocca la connessione fino alla verifica e all'accettazione esplicita della nuova fingerprint.
- [ ] Pannello flottante: pill, espansione, minimizzazione, fullscreen e ripristino non chiudono la shell.
- [ ] Senza connessione non compare la barra di stato; con la barra laterale chiusa il pulsante per riaprirla è visibile e, su macOS, non è coperto dai semafori.
- [ ] Disconnect termina le sessioni del profilo solo nella workspace corrente (l'eliminazione del profilo in tutte); uscita dalla workspace e chiusura finestra la conservano e la riaprono con l'output recente.
- [ ] Terminale bash locale: con «Includi l’output recente del terminale» attivo, `false` tre volte con argomenti diversi fa comparire la pillola del suggerimento e il dialog «Contesto» non mostra l'avviso «Integrazione shell (OSC 133) non rilevata». `printenv PROMPT_COMMAND` non stampa nulla. Con `PROMPT_COMMAND='echo hook'` in `~/.bashrc` compare `hook` a ogni prompt e i codici di uscita restano rilevati. Variabili di `~/.bash_profile` o `~/.profile` sono presenti nella sessione.
- [ ] Limite noto, nessuna modifica di codice: su Debian/Ubuntu, nel terminale bash locale, un utente nel gruppo `sudo` che non ha mai eseguito `sudo` può vedere due volte il suggerimento «To run a command as administrator». Bash legge `/etc/bash.bashrc` e `/etc/profile` lo richiama di nuovo; il messaggio sparisce dopo il primo `sudo`.
- [ ] Container Docker con bash: codici di uscita rilevati come sopra e nessun file nuovo nel container (per esempio in `/tmp`). Container senza bash: parte `sh` con il messaggio sulla cronologia e i codici di uscita restano sconosciuti.
- [ ] SSH con password e due terminali sulla stessa connessione: chiudi il primo; «Verifica» di un lab check funziona ancora tramite il secondo.

## Documenti, AI e lifecycle

- [ ] Apri più PDF e file testuali insieme; cambia e chiudi le schede.
- [ ] Verifica editor Markdown, JSON, JavaScript/TypeScript e Python, più testo semplice per gli altri formati; gutter e numeri di riga rispettano i colori dell'app.
- [ ] Toolbar testo: fullscreen e Salva sono raggruppati a destra.
- [ ] Verifica salvataggio con `Ctrl/Cmd+S` e pulsante Salva sul file originale; controlla il prompt se il file cambia fuori da SHELLDESK.
- [ ] Runtime senza accesso scrivibile: salva una copia e verifica che la UI dica chiaramente che l'originale è invariato.
- [ ] Modifiche non salvate: Annulla mantiene la scheda, Scarta la chiude.
- [ ] File oltre 2 MiB, UTF-8 non valido e formati binari vengono rifiutati senza troncamento.
- [ ] Undicesimo documento rifiutato con messaggio chiaro.
- [ ] Chiusura e riapertura app: i PDF aperti vengono ripristinati automaticamente, inclusi scheda attiva, pagina e zoom, senza banner di riapertura.
- [ ] Impostazione "Ripristina i PDF aperti all’avvio": attiva di default; disattivandola, le copie IndexedDB vengono eliminate e i PDF non vengono ripristinati.
- [ ] Cache locale piena o IndexedDB non disponibile: il PDF resta apribile e la UI segnala che non è stato memorizzato per il ripristino.
- [ ] I file testuali vanno selezionati di nuovo dopo il riavvio; i contenuti non vengono memorizzati.
- [ ] PDF senza testo: contenuto visibile e limite AI dichiarato.
- [ ] AI: modello/thinking host, streaming, stop e Markdown.
- [ ] Anteprima AI: solo il documento attivo. Per un PDF le pagine visibili e quelle adiacenti, nessun altro PDF aperto; per un file testuale il buffer corrente, modifiche non salvate comprese, e nessun altro file. Un file sensibile (`.env`, `id_rsa`, `secrets.yaml`, una chiave PEM) non viene inviato e il chip «Contesto» mostra un avviso.
- [ ] Output terminale escluso di default; dopo consenso verifica limite e redazione.
- [ ] Blocchi shell: Copia, Inserisci senza Enter, rifiuto snippet multilinea e sessione cambiata.
- [ ] Uscita/disattivazione pulisce observer, listener, stream e processi.

## Apprendimento attivo

- [ ] Lab check: la scheda compare subito dopo il messaggio dell'assistente che la propone. Dopo uscita dalla workspace e dopo un riavvio del backend torna nella stessa posizione.
- [ ] «Verifica» mostra l'esito sulla scheda: superata in verde, non superata in arancione, errore di esecuzione in rosso; «Verifica in corso…», strumento non disponibile e comando rifiutato senza colore di stato.
- [ ] Dopo «Verifica» l'esito compare nel composer (titolo ed esito, mai l'output atteso), con il cursore alla fine e niente inviato. Con una bozza già scritta l'esito va a capo sotto la bozza; ripetendo la stessa verifica la riga non viene duplicata. Lo stesso vale mentre l'assistente risponde e durante la dettatura.
- [ ] Chiedi all'assistente di correggere una verifica già proposta con lo stesso id: la scheda esistente si aggiorna al suo posto (testo nuovo, suggerimento nascosto, esito azzerato) e «Verifica» esegue il nuovo comando.
- [ ] Suggerimento: tre comandi falliti di fila in bash locale o Docker fanno comparire la pillola sopra il composer. Cliccandola parte la richiesta con l'errore allegato anche se l'output del terminale è escluso. Con il pannello AI chiuso compare invece un punto sul pulsante dell'assistente.
- [ ] Pillola del suggerimento con la barra laterale stretta: il motivo viene troncato e «Chiedi un indizio» resta visibile. Mentre l'assistente risponde l'azione è disattivata e il tooltip dice «Disponibile quando l’assistente ha finito». Con un lettore di schermo il suggerimento viene annunciato una sola volta.
- [ ] Lo stesso comando fallito due volte nomina quel comando; tre comandi diversi falliti mostrano «Diversi comandi falliti di fila». Ctrl+C e `grep` senza corrispondenze non fanno comparire la pillola.
- [ ] Dopo una verifica superata o fallita, il dialog «Contesto» elenca le righe del profilo di studio.
- [ ] Impostazioni, «Azzera profilo di studio»: dopo la conferma il dialog «Contesto», anche se già aperto, non mostra più righe del profilo subito, senza un nuovo invio, in nessuna workspace.

## Assistente

- [ ] Modalità didattica: cambiarla dal chip nella workspace A non cambia la workspace B. Cambiare «Modalità didattica predefinita» nelle impostazioni cambia solo le workspace che non hanno mai scelto dal chip; la risposta segue la modalità mostrata dal chip.
- [ ] Cancella chat: il cestino mostra la pillola «Cancella chat?» e il focus passa su di essa; Invio cancella. Esc o un secondo clic sul cestino annullano. Dopo 4 secondi senza conferma la pillola sparisce e il focus torna al cestino.
- [ ] I tre puntini di attesa spariscono appena compare testo in streaming o uno strumento in esecuzione.
- [ ] Tema scuro e chiaro: il focus da tastiera sul pulsante di invio è visibile; il pulsante copia sta dentro il messaggio senza coprire il testo; la pillola «Cancella chat?» ha la stessa altezza dei pulsanti a icona.

## Build

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `dist/vendor/node-pty` include un addon `.node` compatibile col backend target.
- [ ] Il bundle è stato costruito e una sessione PTY reale è stata verificata sul sistema target (Windows, macOS o Linux).
- [ ] Docker Desktop Windows è verificato con endpoint `npipe:////./pipe/docker_engine` o con un Docker context.
- [ ] `dist/pdf.worker.min.mjs` è accanto a `main.js`; PDF.js funziona senza CDN.
