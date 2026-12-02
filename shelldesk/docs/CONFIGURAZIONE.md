# Configurazione ShellDesk

## Docker locale

1. Installa Docker CLI sul backend host e verifica che l'utente LearnHarness possa usare il daemon.
2. Crea un profilo Docker con un endpoint supportato dal sistema: `unix:///var/run/docker.sock` su Linux; su macOS Docker Desktop seleziona il Docker context gestito dalla CLI oppure inserisci il percorso assoluto del socket sotto la home dell'utente (per esempio `/Users/nomeutente/.docker/run/docker.sock`, senza `~`). Su Windows usa `npipe:////./pipe/docker_engine`. I Docker context devono essere configurati nella CLI dell'utente che esegue LearnHarness.
3. Esegui **Test connection** e seleziona un container già in esecuzione.

L'accesso al daemon Docker concede poteri elevati e può permettere di montare file system host o avviare container privilegiati. Usa un host o daemon dedicato quando possibile.

## Docker remoto

ShellDesk blocca endpoint `tcp://` diretti. Crea e verifica un context TLS con gli strumenti Docker ufficiali, quindi inserisci il nome del context nel profilo. Quando è selezionato un context, Docker CLI usa la configurazione del context.

Non usare un context remoto senza aver verificato che abiliti TLS e convalidi il certificato del daemon. ShellDesk non disabilita le verifiche TLS e non installa certificati.

## SSH

1. Inserisci host, porta, username e percorso della chiave privata. Il backend usa OpenSSH e rispetta la configurazione dell'utente che esegue LearnHarness.
2. Esegui il test e controlla il fingerprint. Al primo utilizzo viene memorizzato (TOFU); confrontalo con un canale indipendente se richiesto dal tuo ambiente.
3. Se il fingerprint cambia, la connessione viene bloccata. Verifica il cambio e aggiorna `known_hosts` manualmente prima di riprovare.

Con autenticazione password, OpenSSH la richiede nel terminale interattivo. La password non viene salvata dal plugin. Non salvarla nei profili o nei file di configurazione.

## Workspace

Ogni workspace conserva solo preferenze modello/contesto AI, larghezza del pannello, nomi dei PDF e pagina/zoom. Non salva PDF, percorsi locali, password o sessioni PTY. Alla riapertura seleziona nuovamente i file PDF.
