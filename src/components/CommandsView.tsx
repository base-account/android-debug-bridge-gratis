import { useMemo, useState } from 'react';
import { Check, Copy, Play, Search, SquarePen } from 'lucide-react';
import { ADB_COMMAND_PRESETS, COMMAND_CATEGORIES } from '../data/commands';

interface CommandsViewProps {
  isConnected: boolean;
  onRunCommand: (command: string) => void;
  onInsertCommand: (command: string) => void;
}

export function CommandsView({
  isConnected,
  onRunCommand,
  onInsertCommand,
}: CommandsViewProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof COMMAND_CATEGORIES)[number]>('Tutti');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ADB_COMMAND_PRESETS.filter((preset) => {
      if (category !== 'Tutti' && preset.category !== category) return false;
      if (!q) return true;
      return (
        preset.title.toLowerCase().includes(q) ||
        preset.command.toLowerCase().includes(q) ||
        preset.description.toLowerCase().includes(q) ||
        preset.category.toLowerCase().includes(q)
      );
    });
  }, [query, category]);

  const handleCopy = async (id: string, command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <section
      aria-label="Catalogo comandi rapidi ADB"
      className="h-full overflow-y-auto px-4 py-6 sm:px-8"
    >
      <div className="mx-auto max-w-5xl">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
              Comandi rapidi
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Seleziona un comando ADB per eseguirlo subito nel terminale o modificarne i parametri.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cerca comando o parola chiave..."
              aria-label="Cerca comandi ADB"
              className="h-10 w-full rounded-lg border border-slate-800 bg-[#111720] pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
        </div>

        {/* Category segmented buttons */}
        <div className="mt-5 flex flex-wrap gap-1.5" role="tablist" aria-label="Categorie comandi">
          {COMMAND_CATEGORIES.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(cat)}
                className={`h-9 rounded-lg px-3.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#111720] text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {/* Command list */}
        {filtered.length === 0 ? (
          <div className="mt-8 rounded-xl border border-dashed border-slate-800 bg-[#111720]/60 px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-300">Nessun comando trovato</p>
            <p className="mt-1 text-xs text-slate-500">
              Prova a cercare un altro termine o seleziona la categoria &ldquo;Tutti&rdquo;.
            </p>
          </div>
        ) : (
          <div className="mt-5 divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800 bg-[#111720]">
            {filtered.map((preset) => (
              <article
                key={preset.id}
                className="flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-slate-800/30 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{preset.category}</span>
                    {preset.streaming && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-300">Flusso continuo</span>
                      </>
                    )}
                    {preset.isDanger && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-300">Azione sensibile</span>
                      </>
                    )}
                  </div>
                  <h2 className="mt-1 text-sm font-semibold text-slate-100">{preset.title}</h2>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-400">
                    {preset.description}
                  </p>
                  <code className="mt-2 block overflow-x-auto whitespace-pre rounded-md bg-[#0B0F14] px-3 py-1.5 font-mono text-xs text-emerald-300">
                    {preset.command}
                  </code>
                </div>

                <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-stretch lg:flex-row lg:items-center">
                  <button
                    type="button"
                    onClick={() => void handleCopy(preset.id, preset.command)}
                    title="Copia comando"
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 whitespace-nowrap"
                  >
                    {copiedId === preset.id ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedId === preset.id ? 'Copiato' : 'Copia'}
                  </button>

                  {preset.needsArgument || preset.isDanger ? (
                    <button
                      type="button"
                      onClick={() => onInsertCommand(preset.command)}
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-slate-800 px-3 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-700 whitespace-nowrap"
                    >
                      <SquarePen className="h-3.5 w-3.5" />
                      Inserisci
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onRunCommand(preset.command)}
                      disabled={!isConnected && preset.command !== 'adb devices'}
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 whitespace-nowrap"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Esegui
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
