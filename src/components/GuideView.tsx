import { ExternalLink, ShieldCheck } from 'lucide-react';
import { InstallAppButton } from './InstallAppButton';
import type { WebUsbEnvironment } from '../types/adb';

interface GuideViewProps {
  env: WebUsbEnvironment;
  onOpenConnect: () => void;
}

export function GuideView({ env, onOpenConnect }: GuideViewProps) {
  return (
    <section
      aria-label="Guida alla configurazione USB"
      className="h-full overflow-y-auto px-4 py-6 sm:px-8"
    >
      <div className="mx-auto max-w-3xl space-y-8">
        <div className="border-b border-slate-800/80 pb-5">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
            Guida alla connessione USB
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Questa console comunica direttamente con Android tramite WebUSB e il protocollo ADB
            nativo, senza installare server o estensioni sul computer.
          </p>
        </div>

        {/* Step-by-step setup */}
        <ol className="space-y-6">
          <li className="grid gap-1 sm:grid-cols-[40px_1fr]">
            <span className="font-mono text-sm font-semibold tabular-nums text-emerald-400">
              01.
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Attiva le Opzioni sviluppatore su Android
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-400">
                Apri <strong className="font-medium text-slate-200">Impostazioni</strong> →{' '}
                <strong className="font-medium text-slate-200">Informazioni sul telefono</strong> e
                tocca 7 volte su{' '}
                <strong className="font-medium text-slate-200">Numero build</strong> finché compare
                il messaggio di conferma.
              </p>
            </div>
          </li>

          <li className="grid gap-1 sm:grid-cols-[40px_1fr]">
            <span className="font-mono text-sm font-semibold tabular-nums text-emerald-400">
              02.
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-100">Abilita il Debug USB</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-400">
                Torna in <strong className="font-medium text-slate-200">Sistema</strong> →{' '}
                <strong className="font-medium text-slate-200">Opzioni sviluppatore</strong> e
                attiva l&apos;interruttore{' '}
                <strong className="font-medium text-slate-200">Debug USB</strong>. Su alcuni modelli
                Xiaomi o Redmi potrebbe essere necessario abilitare anche &ldquo;Debug USB
                (impostazioni di sicurezza)&rdquo;.
              </p>
            </div>
          </li>

          <li className="grid gap-1 sm:grid-cols-[40px_1fr]">
            <span className="font-mono text-sm font-semibold tabular-nums text-emerald-400">
              03.
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Collega il cavo USB e libera la porta ADB
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-400">
                Usa un cavo dati USB affidabile. Se sul computer è già in esecuzione il demone ADB
                locale, chiudilo prima dal terminale di sistema con:
              </p>
              <code className="mt-2 inline-block rounded-md bg-[#111720] px-3 py-1.5 font-mono text-xs text-emerald-300 border border-slate-800">
                adb kill-server
              </code>
            </div>
          </li>

          <li className="grid gap-1 sm:grid-cols-[40px_1fr]">
            <span className="font-mono text-sm font-semibold tabular-nums text-emerald-400">
              04.
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Premi Connect e autorizza sullo schermo del telefono
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-400">
                Clicca <strong className="font-medium text-slate-200">Connect</strong> in alto,
                seleziona il tuo telefono nel selettore del browser e accetta il popup{' '}
                <em>&ldquo;Consenti debug USB?&rdquo;</em> direttamente sullo schermo Android.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onOpenConnect}
                  className="inline-flex h-9 items-center rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-500"
                >
                  Connect
                </button>
                {env.inIframe && (
                  <a
                    href={typeof window !== 'undefined' ? window.location.href : '#'}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800"
                  >
                    Apri in una nuova scheda
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>
          </li>
        </ol>

        {/* Wireless ADB section */}
        <div className="border-t border-slate-800/80 pt-6">
          <h2 className="text-lg font-semibold text-slate-100">
            Connessione wireless (IP e porta)
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Puoi collegarti anche senza cavo USB inserendo l&apos;indirizzo IP e la porta del
            dispositivo nella scheda <strong className="font-medium text-slate-200">Wireless</strong>{' '}
            del pannello <strong className="font-medium text-slate-200">Connect</strong>, nel campo
            rapido laterale oppure digitando nel terminale:
          </p>
          <code className="mt-2.5 inline-block rounded-md border border-slate-800 bg-[#111720] px-3 py-1.5 font-mono text-xs text-emerald-300">
            adb connect 192.168.1.42:5555
          </code>
          <ul className="mt-3 space-y-1.5 text-sm leading-relaxed text-slate-400">
            <li>
              <strong className="font-medium text-slate-200">Modalità supportata (TCP/IP 5555):</strong>{' '}
              collega prima il telefono via USB (sul PC o direttamente in questa app) e abilita la
              porta classica con <code className="font-mono text-slate-300">adb tcpip 5555</code>.
            </li>
            <li>
              <strong className="font-medium text-slate-200">Android 11+ (Debug wireless):</strong>{' '}
              la porta casuale mostrata in <em>Debug wireless</em> usa la cifratura TLS con codice di
              abbinamento (<code className="font-mono text-slate-300">adb pair</code>) e non accetta
              connessioni TCP/IP dirette senza prima attivare la porta{' '}
              <code className="font-mono text-slate-300">5555</code> via USB.
            </li>
            <li>
              <strong className="font-medium text-slate-200">Rete locale obbligatoria:</strong> per
              raggiungere un IP privato (<code className="font-mono text-slate-300">192.168.x.x</code>
              , <code className="font-mono text-slate-300">10.x.x.x</code>), il server che esegue
              l&apos;app deve trovarsi sulla stessa rete Wi-Fi del dispositivo (es. avviando il
              progetto in locale con <code className="font-mono text-slate-300">npm run dev</code>).
            </li>
          </ul>
        </div>

        {/* Recovery & Fastboot section */}
        <div className="border-t border-slate-800/80 pt-6">
          <h2 className="text-lg font-semibold text-slate-100">
            Modalità Recovery e Fastboot
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            Il pulsante <strong className="font-medium text-slate-200">Connect</strong> include un
            adattatore automatico per rilevare i dispositivi Android anche fuori dal sistema
            operativo normale:
          </p>
          <ul className="mt-3 space-y-1.5 text-sm leading-relaxed text-slate-400">
            <li>
              <strong className="font-medium text-slate-200">Recovery e Sideload:</strong>{' '}
              riconosciuti tramite interfaccia USB ADB (<code className="font-mono text-slate-300">0xFF / 0x42 / 0x01</code>).
              Su custom recovery come TWRP/OrangeFox puoi usare la shell ADB direttamente.
            </li>
            <li>
              <strong className="font-medium text-slate-200">Fastboot e Fastbootd:</strong>{' '}
              riconosciuti tramite interfaccia USB Fastboot (<code className="font-mono text-slate-300">0xFF / 0x42 / 0x03</code>).
              La console apre una shell <code className="font-mono text-emerald-300">fastboot&gt;</code>{' '}
              dedicata per <code className="font-mono text-slate-300">getvar</code>,{' '}
              <code className="font-mono text-slate-300">reboot</code>,{' '}
              <code className="font-mono text-slate-300">set_active</code> e{' '}
              <code className="font-mono text-slate-300">oem device-info</code>.
            </li>
            <li>
              <strong className="font-medium text-slate-200">Driver Windows:</strong> in modalità
              Fastboot potrebbe servire il driver WinUSB per <em>Android Bootloader Interface</em>{' '}
              (es. Google USB Driver o Zadig).
            </li>
          </ul>
        </div>

        {/* Browser & OS notes */}
        <div className="border-t border-slate-800/80 pt-6">
          <h2 className="text-sm font-semibold text-slate-100">Compatibilità browser e sistema</h2>
          <dl className="mt-4 divide-y divide-slate-800/70 overflow-hidden rounded-xl border border-slate-800 bg-[#111720] text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
              <dt className="text-slate-400">Supporto WebUSB in questo browser</dt>
              <dd className={env.supported ? 'font-medium text-emerald-400' : 'font-medium text-amber-300'}>
                {env.supported ? 'Disponibile' : 'Non disponibile (usa Chrome, Edge o Brave)'}
              </dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
              <dt className="text-slate-400">Connessione sicura (HTTPS / localhost)</dt>
              <dd
                className={
                  env.isSecureContext ? 'font-medium text-emerald-400' : 'font-medium text-amber-300'
                }
              >
                {env.isSecureContext ? 'Attiva' : 'Richiesta'}
              </dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
              <dt className="text-slate-400">Browser compatibili</dt>
              <dd className="text-slate-200">Chrome, Edge, Brave, Opera, Vivaldi</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
              <dt className="text-slate-400">Driver su Windows</dt>
              <dd className="text-slate-200">WinUSB (es. Google USB Driver / Zadig)</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
              <dt className="text-slate-400">Permessi su Linux</dt>
              <dd className="text-slate-200">Regole udev per USB vendor ID Android</dd>
            </div>
          </dl>
        </div>

        {/* Install / Add to Home Screen section */}
        <div className="border-t border-slate-800/80 pt-6">
          <h2 className="text-lg font-semibold text-slate-100">
            Installa come app (Aggiungi a schermata Home)
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-400">
            ADB Console supporta l&apos;installazione tramite Google Chrome come Progressive Web App
            (PWA) per aprirla direttamente dalla schermata Home o dal desktop in modalità
            standalone, senza barra del browser.
          </p>
          <div className="mt-4">
            <InstallAppButton variant="panel" />
          </div>
        </div>

        {/* Security note */}
        <div className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#111720]/70 p-4 text-xs leading-relaxed text-slate-400">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <p>
            La coppia di chiavi RSA-2048 usata per l&apos;autenticazione ADB viene generata e
            conservata esclusivamente in locale nel tuo browser. Nessun comando né dato del
            dispositivo viene inviato a server esterni.
          </p>
        </div>
      </div>
    </section>
  );
}
