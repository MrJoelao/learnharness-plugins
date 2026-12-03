# Configurazione ShellDesk

## Docker locale

1. Installa Docker CLI sul backend host e verifica che l'utente LearnHarness possa usare il daemon.
2. Crea un profilo Docker. Con l'endpoint predefinito `unix:///var/run/docker.sock` e senza contesto, ShellDesk lascia scegliere il daemon alla Docker CLI, che usa il contesto Docker corrente (`docker context ls`), quindi funziona anche con Docker Desktop, Colima e OrbStack. Un `DOCKER_HOST` esportato nei file di avvio della shell può non arrivare a LearnHarness (per esempio se avviato dal Dock di macOS): in quel caso usa un Docker context. Per un daemon specifico indica il nome di un Docker context oppure un altro endpoint `unix://` con percorso assoluto (per esempio `unix:///Users/nomeutente/.docker/run/docker.sock`, senza `~`). Su Windows usa `npipe:////./pipe/docker_engine`. I Docker context devono essere configurati nella CLI dell'utente che esegue LearnHarness.
3. Esegui **Test connection** e seleziona un container già in esecuzione.

L'accesso al daemon Docker concede poteri elevati e può permettere di montare file system host o avviare container privilegiati. Usa un host o daemon dedicato quando possibile.

## Docker remoto

ShellDesk blocca endpoint `tcp://` diretti, anche quando arrivano da `DOCKER_HOST` senza `DOCKER_TLS_VERIFY`. Crea e verifica un context TLS con gli strumenti Docker ufficiali, quindi inserisci il nome del context nel profilo. Quando è selezionato un context, Docker CLI usa la configurazione del context.

Non usare un context remoto senza aver verificato che abiliti TLS e convalidi il certificato del daemon. ShellDesk non disabilita le verifiche TLS e non installa certificati.

## SSH

1. Inserisci host, porta, username e percorso della chiave privata. Il backend usa OpenSSH dell'utente che esegue LearnHarness. Come host puoi indicare un nome, un indirizzo o un alias di `~/.ssh/config`; valgono anche `ProxyJump`, `ProxyCommand` e `HostKeyAlias` (come OpenSSH, `HostKeyAlias none` indica un host chiamato letteralmente `none`). Un `RemoteCommand` configurato resta attivo nel terminale senza cartella iniziale; viene ignorato quando ShellDesk deve eseguire un proprio comando. Con la porta 22 (il valore predefinito) ssh usa la `Port` del file, se presente; un'altra porta ha la precedenza, così come l'utente del profilo su `User`. I jump host vengono verificati con il tuo `known_hosts`: collegati prima una volta da un terminale e assicurati che accettino la chiave senza chiedere password o passphrase (ssh-agent). La chiave del server di destinazione resta invece legata al profilo. Una chiave con passphrase viene sbloccata nel terminale; il test e i comandi non interattivi richiedono invece che sia caricata in ssh-agent (`ssh-add`).
2. Esegui il test e controlla il fingerprint. Al primo utilizzo viene memorizzato (TOFU); confrontalo con un canale indipendente se richiesto dal tuo ambiente.
3. Se il fingerprint cambia, la connessione viene bloccata. Verifica la nuova impronta con l'amministratore, poi premi **Connetti** sul profilo, **Verifica connessione** e **Accetta nuova chiave e connetti**. Non serve modificare `known_hosts`: ShellDesk non lo legge.

Con autenticazione password, OpenSSH la richiede nel terminale interattivo. La password non viene salvata dal plugin. Non salvarla nei profili o nei file di configurazione.

## Workspace

Ogni workspace conserva solo preferenze modello/contesto AI, larghezza del pannello, nomi dei PDF e pagina/zoom. Non salva PDF, percorsi locali, password o sessioni PTY. Alla riapertura seleziona nuovamente i file PDF.
