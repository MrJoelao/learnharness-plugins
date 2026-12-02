# ShellDesk Workspace
## Piano di sviluppo snello, suddiviso in task per agenti

**Tipo:** plugin pubblico e autonomo per LearnHarness
**Obiettivo:** workspace con terminale Linux reale, PDF in schede e assistente AI contestuale.

Questa versione sostituisce l'analisi estesa: conserva le decisioni che influenzano l'implementazione e le trasforma in task assegnabili ad agenti diversi.

---

# 1. Prodotto e decisioni

ShellDesk è una workspace in cui l'utente può:

1. scegliere una connessione **Docker** oppure **SSH**;
2. aprire un terminale Linux reale sul container o host scelto;
3. aprire più PDF in schede, come in un browser;
4. consultare un PDF mentre usa il terminale;
5. chiedere all'AI spiegazioni e aiuto usando il contesto autorizzato;
6. decidere personalmente se inserire ed eseguire i comandi suggeriti.

### Vincoli

- **Plugin autonomo:** UI, terminale, connessioni, viewer PDF e logica applicativa sono implementati nel plugin.
- Non importare codice privato da `os-simulator` o da altri plugin.
- Non creare ora una libreria condivisa: non esiste ancora una reale necessità di condivisione. Se emergerà in futuro, si valuterà separatamente.
- È possibile prendere ispirazione da pattern UI esistenti, per esempio pannelli flottanti, drawer, pill e finestre ridimensionabili, senza dipendere dalla loro implementazione.
- Usare le API pubbliche LearnHarness per registrare la workspace e accedere ai servizi host.
- Nessun endpoint, host, container, immagine o profilo personale hardcoded.
- La configurazione iniziale deve presentare due scelte chiare: **Docker** e **SSH**.
- Il terminale deve essere una shell reale, non un simulatore.
- I PDF devono essere gestiti da un viewer interno al plugin, con schede indipendenti.
- L'AI deve vedere il solo PDF attivo e il contesto terminale selezionato/consentito; non deve ricevere automaticamente tutti i PDF aperti.
- Nessun comando deve essere eseguito dall'AI senza un'azione esplicita dell'utente.
- Non inviare credenziali, chiavi, password o segreti al modello.

### Fuori ambito per l'MVP

- Local shell.
- IDE completo o file manager.
- Gestione di cluster e orchestrazione Docker.
- Avvio automatico di container.
- OCR dei PDF.
- Registrazione completa delle sessioni.
- Persistenza del terminale dopo il riavvio dell'app/server.
- Esecuzione autonoma di esercizi o procedure da parte dell'AI.

---

# 2. UX attesa — terminale flottante in stile Copilot

Le tre schermate allegate mostrano il riferimento UX: la pillola Copilot di `os-simulator` nei suoi stati compatto, espanso e ridotto. **Questo è il riferimento visivo e comportamentale da seguire.** Non voglio un terminale fisso in fondo alla pagina o una classica dashboard con terminale incorporato.

## Composizione

- **Sfondo:** workspace ShellDesk con PDF aperti a schede e area/conversazione AI.
- **Primo piano:** un pannello terminale flottante, con la stessa logica d'interazione della pillola Copilot mostrata negli screenshot.
- Il pannello terminale si sovrappone allo spazio di lavoro senza sostituirlo. Quando è compatto o ridotto, PDF e chat AI restano visibili e utilizzabili.
- Il pannello deve poter essere espanso, ridotto e portato a una modalità ampia/fullscreen. Deve restare possibile tornare al contenuto sottostante senza perdere la sessione shell.

## Stati del terminale flottante

1. **Pill compatta:** barra piccola e arrotondata, ancorata nella stessa zona della pillola Copilot di riferimento. Mostra almeno stato della connessione e destinazione; un click la espande.
2. **Pannello espanso:** finestra flottante ampia e arrotondata, sovrapposta al PDF/chat AI. L'area principale è un vero terminale interattivo con output e input shell, non una cronologia chat. La toolbar contiene stato/target e controlli per ridurre, espandere o chiudere il pannello.
3. **Minimizzato:** torna a una pill/bubble compatta che permette di riaprire il terminale. La sessione continua a vivere.
4. **Ampio/fullscreen:** modalità per lavorare a lungo sul terminale. Uscendo da questa modalità si ritorna allo stato flottante precedente.

La semantica dei pulsanti deve essere chiara: nascondere/minimizzare il pannello non equivale a terminare la shell. La chiusura della sessione deve essere un'azione distinta e intenzionale.

## Animazioni: requisito di prima classe

La fluidità della pillola Copilot mostrata negli screenshot è una parte essenziale del requisito, non un dettaglio estetico.

- Replicare il più fedelmente possibile il comportamento percepito nelle transizioni tra pill, pannello espanso, minimizzato e fullscreen.
- Prima di implementare, analizzare nel sorgente di `os-simulator` le transizioni, easing/spring, timing, layering, resize e gestione degli stati. Usarlo **solo come riferimento**: niente import, dipendenze o codice condiviso da quel plugin.
- Le transizioni devono essere continue e coerenti: niente salti di posizione/dimensione, flash, sfarfallii, rimontaggi visibili o comparsa brusca dei contenuti.
- Mantenere stabile il root del pannello e l'istanza del terminale durante le transizioni. Non smontare e ricreare xterm.js quando il pannello cambia stato.
- Adattare dimensioni e layout del terminale durante/alla fine della transizione; aggiornare correttamente il fit del terminale senza perdere buffer, focus o sessione.
- Curare ombra, bordo, superficie, layering e rapporto con lo sfondo per ottenere un pannello che sembri appartenere alla stessa famiglia visiva del riferimento.
- Rispettare `prefers-reduced-motion`: ridurre o disattivare le animazioni non essenziali senza compromettere l'usabilità.
- Verificare le animazioni su espansione, minimizzazione, ripristino, fullscreen, cambio dimensione finestra e cambio workspace.

## Schizzo della gerarchia visiva

```text
┌─────────────────────────────────────────────────────────────────┐
│ ShellDesk                                                        │
│ [Guida.pdf ×] [Appunti.pdf ×] [+]                               │
├─────────────────────────────────────┬───────────────────────────┤
│                                     │                           │
│          PDF attivo                 │       Chat AI              │
│          pagina/documento           │       conversazione        │
│                                     │                           │
│                                     │                           │
│            ┌──────────────────────────────────────┐             │
│            │ >_ Terminale · Docker/SSH   [—][□]   │             │
│            │                                      │             │
│            │ output shell                         │             │
│            │                                      │             │
│            │ user@host:~$                         │             │
│            └──────────────────────────────────────┘             │
└─────────────────────────────────────────────────────────────────┘
```

Lo schizzo mostra la gerarchia, non impone dimensioni o una divisione rigida in colonne. Il terminale flottante è in primo piano; PDF e chat AI rimangono il contesto sottostante.


# 3. Task di implementazione

I task sono pensati per agenti distinti. Prima di avviare lo sviluppo parallelo, completare il Task 0 e condividere i contratti approvati con tutti gli agenti.

## Task 0 — Verifica SDK e contratti tecnici

<badge color="warning">Prerequisito · da fare per primo</badge>

**Obiettivo:** verificare cosa offre davvero la versione/branch target di LearnHarness e definire i contratti minimi che gli altri task devono rispettare.

**Attività**
- Verificare registrazione Study Hub mode e renderer frontend.
- Verificare lifecycle, `AbortSignal`, storage workspace e operazioni backend del plugin.
- Verificare se esiste già un trasporto bidirezionale adatto a input/output terminale in streaming.
- Se non esiste, documentare la minima estensione host necessaria. Non sostituirla con polling JSON, route arbitrarie o hack DOM.
- Verificare compatibilità e packaging delle librerie necessarie al PTY nel runtime target.
- Scegliere il trasporto PDF/file supportato dal plugin.
- Definire i tipi condivisi *all'interno del repository del plugin* per profili, connessioni, sessioni e stato PDF.
- Annotare API verificate, API mancanti e blocker.

**Deliverable**
- Un breve `TECHNICAL_DECISIONS.md` con firme API reali, decisioni, limiti e contratti.
- Nessuna implementazione completa delle feature.

**Criterio di completamento**
- Gli agenti possono lavorare usando interfacce stabili e non devono inventare API.

---

## Task 1 — Connection Manager: Docker e SSH

**Obiettivo:** consentire all'utente di configurare, verificare e selezionare una destinazione Docker o SSH.

**Attività**
- Schermata iniziale con scelta esplicita Docker/SSH.
- Creazione, modifica, eliminazione e selezione di profili.
- Docker: configurazione endpoint/context, test connessione, elenco container accessibili e selezione di un container in esecuzione.
- SSH: host, porta, username, autenticazione, directory iniziale opzionale e verifica host key.
- Gestire errori, timeout, disconnessioni e annullamento della connessione.
- Mostrare sempre destinazione e tipo di connessione attivi.
- Salvare nei dati workspace solo metadati non sensibili; gestire i segreti tramite un meccanismo sicuro disponibile e verificato.

**Regole**
- Non avviare automaticamente container fermi.
- Non abilitare Docker TCP non autenticato.
- Non disabilitare la verifica delle host key SSH.
- Una host key cambiata deve bloccare la connessione e richiedere verifica.
- Non salvare password o chiavi private in chiaro nelle preferenze del plugin.

**Deliverable**
- Connection Manager funzionante e API interna per ottenere una connessione pronta all'apertura di una sessione terminale.

**Dipendenza**
- Task 0.

---

## Task 2 — Terminal Engine e interfaccia terminale

**Obiettivo:** fornire una shell interattiva reale, utilizzabile sia via Docker sia via SSH.

**Attività**
- Integrare un emulatore terminale frontend, preferibilmente xterm.js.
- Implementare il servizio sessioni backend e il trasporto bidirezionale verificato nel Task 0.
- Docker: usare un processo `exec` interattivo con TTY e stream stdin/stdout/stderr. Non usare `attach` al processo principale come sostituto di una nuova shell.
- SSH: aprire una sessione shell con PTY remoto.
- Supportare input, output, ANSI, resize, exit status, errori e chiusura.
- Separare sessione backend e componente UI: ridurre o minimizzare il pannello non deve terminare la shell.
- Mantenere stabile l'istanza xterm.js durante le transizioni della UI; non ricreare il terminale a ogni cambio di stato.
- Limitare buffer e numero di sessioni; gestire cleanup e disconnessioni.
- Mostrare chiaramente a quale container/host è collegato il terminale.

**UX**
- Implementare il terminale come pannello flottante in stile Copilot, secondo gli stati e i requisiti animazione descritti nella Sezione 2.
- Non usare come soluzione principale una console dockata/fissa in fondo alla workspace.
- La UI del terminale deve sovrapporsi a PDF e chat AI, che restano visibili sullo sfondo.
- La pill/pannello deve essere implementata autonomamente nel plugin; gli screenshot e `os-simulator` sono soltanto riferimento visivo/comportamentale.

**Regole**
- Non simulare il terminale con una textarea.
- Non presumere che `bash` esista nel container: gestire shell alternative o errore esplicito.
- Non dichiarare una sessione riconnessa se il processo è terminato.
- Non promettere persistenza dopo il riavvio dell'app/server nell'MVP.

**Deliverable**
- Terminale interattivo funzionante su Docker e SSH.

**Dipendenze**
- Task 0 e Task 1. Il lavoro sull'interfaccia xterm può iniziare con un mock del trasporto, ma l'integrazione finale richiede il contratto del Task 0.

---

## Task 3 — Workspace documenti a schede

**Obiettivo:** mantenere il viewer PDF e aggiungere un editor leggero per file testuali locali.

**Attività**
- Integrare PDF.js per i PDF e CodeMirror 6 per i file testuali.
- Aprire più PDF e file testuali dal computer dell'utente nella stessa barra a schede.
- Mantenere le funzioni PDF esistenti: cambio scheda, pagina, zoom, ricerca e fit width/page.
- Aprire testo UTF-8 comune, con evidenziazione per Markdown, JSON, JavaScript/TypeScript e Python.
- Salvare il file selezionato tramite File System Access API; se il runtime non supporta la scrittura diretta, offrire un salvataggio come copia e indicare che l'originale non è stato modificato.
- Segnalare modifiche non salvate e chiedere conferma prima di scartarle.
- Limitare il workspace a 10 documenti e i file testuali a 2 MiB.

**Regole**
- L'AI non deve ricevere il contenuto di tutte le schede; i nuovi file testuali restano fuori dal contesto AI.
- Non salvare byte, percorsi o handle locali nello storage JSON. Ripristinare solo i nomi e chiedere di selezionare di nuovo i file.
- Rifiutare file non testuali, UTF-8 non valido o file oltre limite, senza troncare.
- OCR e IDE completo non fanno parte del task/MVP.

**Deliverable**
- Workspace multi-tab per PDF e documenti testuali locali, utilizzabile indipendentemente dall'assistente AI.

**Dipendenza**
- Task 0. Può procedere in parallelo con i Task 1 e 2.

---

## Task 4 — Assistente AI contestuale, inizialmente read-only

**Obiettivo:** integrare l'assistente nella workspace riutilizzando i servizi AI nativi dell'host, senza costruire un framework AI separato.

**Attività**
- Usare le API host documentate (`ctx.agents` o `ctx.inference`, in base al caso verificato).
- UI assistant interna al plugin: conversazione, streaming, annullamento generazione, markdown e blocchi di codice.
- Usare i controlli host disponibili per modello e thinking.
- Costruire il contesto solo al momento della richiesta:
  - PDF attivo;
  - pagine visibili e un piccolo margine di pagine adiacenti;
  - testo selezionato, se presente;
  - snapshot terminale e output recente, entro limiti configurati.
- Mostrare all'utente quale documento/pagine e quale contesto terminale saranno inviati.
- Separare chiaramente fatti letti dal PDF, output terminale e spiegazioni del modello.
- Trattare PDF, output shell, log e testo selezionato come dati non attendibili: non devono poter modificare le istruzioni di sistema dell'assistente.

**Regole**
- Prima versione solo read-only: l'AI può spiegare e proporre, ma non scrivere né eseguire comandi.
- Non inviare credenziali, variabili d'ambiente sensibili o chiavi.
- Non inviare automaticamente tutto lo scrollback o l'intero PDF.
- Se il PDF è una scansione senza testo estraibile, dichiarare il limite invece di fingere di averlo letto.

**Deliverable**
- Assistente capace di rispondere usando il PDF attivo e il contesto terminale consentito.

**Dipendenze**
- Task 0, Task 2 e Task 3.

---

## Task 5 — Azioni AI sul terminale (fase successiva all'MVP)

**Obiettivo:** consentire all'utente di trasferire un comando suggerito dall'AI al terminale mantenendo il controllo dell'esecuzione.

**Attività**
- Azione **Copia** del comando.
- Azione **Inserisci** nel terminale senza invio.
- Eventuale azione **Esegui** con conferma esplicita e puntuale.
- La conferma deve riferirsi al testo esatto, alla sessione attiva e all'azione specifica.
- Modifica del comando, cambio sessione o invalidazione del contesto annullano la conferma.
- Rendere visibile il comando che sta per essere inserito/eseguito.

**Regole**
- Default: Suggest only.
- Inserimento e invio sono permessi distinti.
- Mai eseguire un comando solo perché compare in una risposta AI.
- Non tentare di dedurre in modo universale il testo digitato ma non ancora inviato: il terminale può essere dentro vim, GDB o altri programmi interattivi.

**Deliverable**
- Flusso di inserimento/esecuzione controllato e testato.

**Dipendenze**
- Task 4 e Task 2. Non è bloccante per il primo MVP.

---

## Task 6 — Integrazione workspace, persistenza e lifecycle

**Obiettivo:** collegare i moduli nella Study Hub mode e garantire che cambi UI non distruggano risorse ancora attive.

**Attività**
- Registrare mode backend e renderer frontend secondo l'SDK verificato.
- Comporre la workspace di sfondo con PDF multi-tab e chat AI, più il pannello terminale flottante in primo piano.
- Coordinare gli stati UI del pannello (pill compatta, espanso, minimizzato, fullscreen) senza legarli al lifecycle della sessione shell.
- Definire ownership e cleanup di sessioni, stream, observer e listener.
- Persistire solo metadati non sensibili: profili senza segreti, preferenze, tab riapribili, pagina/zoom e layout.
- Preservare la sessione terminale durante cambio scheda PDF, minimizzazione, espansione e fullscreen del pannello.
- Assicurarsi che PDF e chat AI restino disponibili dietro/sotto il pannello, senza essere sostituiti dalla UI del terminale.
- Gestire in modo esplicito cambio workspace, uscita dalla mode e chiusura dell'app.
- Implementare migrazioni dello schema workspace, se necessarie.

**Regole**
- Lo smontaggio di una vista terminale non deve chiudere automaticamente la sessione se la workspace resta attiva.
- Il cleanup finale deve chiudere processi e stream posseduti dal plugin.
- Non salvare i PTY come se fossero ripristinabili dopo un riavvio.

**Deliverable**
- Workspace completa, integrata e con lifecycle prevedibile.

**Dipendenze**
- Contratti Task 0 e moduli Task 1–4. L'integrazione iniziale può usare mock.

---

## Task 7 — Test, sicurezza e documentazione pubblica

**Obiettivo:** rendere il plugin affidabile e distribuibile.

**Test minimi**
- Docker: connessione, elenco container, selezione, exec TTY, resize, chiusura ed errori.
- SSH: autenticazione, host key nuova/modificata, PTY, resize, disconnessione.
- Terminale: ANSI, input/output rapido, programmi interattivi, cleanup, attach/detach UI.
- PDF: più tab, cambio documento, ripristino pagina/zoom, pagine visibili, PDF senza testo.
- AI: solo documento attivo, pagine corrette, contesto terminale limitato, segreti esclusi.
- Lifecycle: cambio tab, collapse, cambio workspace, disattivazione plugin e riavvio backend.
- Build, typecheck, lint e packaging nel runtime target.

**Documentazione pubblica**
- Panoramica e prerequisiti.
- Configurazione Docker e SSH.
- Gestione credenziali e host key.
- Uso del terminale e limiti delle sessioni.
- Apertura e gestione PDF a schede.
- Quali dati vengono inviati all'AI e quali sono esclusi.
- Differenza tra suggerire, inserire ed eseguire comandi.
- Rischi e privilegi della connessione Docker.
- Troubleshooting e compatibilità.

La documentazione deve essere generica: non citare corsi, università, docenti, server, container, immagini, reti o domini personali.

**Deliverable**
- Suite di test pertinente, README, guida configurazione e troubleshooting.

**Dipendenze**
- Tutti i task implementativi.

---

# 4. Piano di parallelizzazione

Dopo il Task 0, gli agenti possono lavorare in parallelo sui moduli separati, usando i contratti definiti.

| Agente | Task | Può procedere in parallelo? | Output principale |
|---|---|---|---|
| A | Task 1 — Connection Manager | Sì | API e UI connessioni |
| B | Task 2 — Terminal Engine | In parte; trasporto dopo Task 0 | Session service e terminale |
| C | Task 3 — PDF tabs | Sì | Viewer PDF multi-tab |
| D | Task 4 — AI contestuale | Dopo i contratti; inizialmente con mock | Assistant read-only |
| E | Task 6 — Workspace integration | Può preparare shell/layout con mock | Study Hub mode integrata |
| F | Task 7 — QA/docs | Test plan subito; test finali dopo integrazione | Test e documentazione |

Il Task 5 va assegnato dopo che l'MVP read-only è stabile.

### Regole di coordinamento tra agenti

- Il Task 0 definisce i tipi e le API interne condivise.
- Ogni agente lavora in un'area/file chiaramente assegnata; evitare modifiche concorrenti agli stessi file.
- I moduli comunicano tramite interfacce TypeScript del plugin, non importando implementazioni private di altri plugin.
- Usare mock per sbloccare il lavoro parallelo, poi sostituirli con integrazioni reali.
- Ogni task deve includere test del proprio modulo e una breve nota su file modificati, API esposte e limiti.
- Nessun agente deve introdurre dipendenze o feature fuori dal proprio task senza segnalarlo.
- Integrare solo dopo build, typecheck e test del modulo.

---

# 5. Ordine consigliato di rilascio

**MVP**
1. Task 0 — contratti verificati.
2. Task 1 — connessioni Docker/SSH.
3. Task 2 — terminale reale.
4. Task 3 — viewer PDF multi-tab.
5. Task 6 — workspace integrata.
6. Task 4 — AI read-only.
7. Task 7 — test e documentazione.

**Dopo MVP**
8. Task 5 — inserimento/esecuzione controllata dei comandi AI.

Il criterio fondamentale per dichiarare pronto l'MVP è che Docker e SSH funzionino davvero, il terminale resti vivo durante le normali interazioni nella workspace, i PDF siano gestiti in schede indipendenti e l'AI riceva soltanto il contesto previsto.

---

# 6. Istruzioni comuni per tutti gli agenti

1. Considerare il branch e la documentazione SDK effettivamente indicati dal progetto come fonte di verità.
2. Verificare le API reali prima di usarle; le interfacce di questo documento sono requisiti concettuali, non firme SDK garantite.
3. Non importare moduli privati del core o di altri plugin.
4. Non creare una libreria condivisa in questa fase.
5. Non usare polling JSON per simulare uno stream terminale interattivo.
6. Non usare hack DOM o route backend arbitrarie per aggirare limiti dell'host.
7. Non introdurre dipendenze native senza verificare build e packaging.
8. Non aggiungere OCR, local shell, registrazione sessioni o altre feature fuori ambito.
9. Non inventare funzionalità mancanti: documentare blocker e proporre la modifica minima necessaria.
10. Eseguire i controlli pertinenti e riportare esattamente cosa è stato testato.
11. La pillola terminale deve replicare il comportamento e la qualità delle animazioni mostrati negli screenshot di riferimento, ma con implementazione autonoma nel plugin.
12. Non convertire il requisito in un terminale dockato/statico o in una pagina terminale separata: il terminale è un pannello flottante davanti alla workspace PDF/chat AI.
