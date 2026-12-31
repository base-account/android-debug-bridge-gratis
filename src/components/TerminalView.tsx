import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  Clock,
  Columns2,
  Copy,
  Download,
  Plus,
  SendHorizontal,
  Square,
  SquareTerminal,
  TerminalSquare,
  Trash2,
  Usb,
  Wifi,
  X,
} from 'lucide-react';
import { FASTBOOT_AUTOCOMPLETE_SUGGESTIONS } from '../adb/fastboot';
import { AUTOCOMPLETE_SUGGESTIONS } from '../data/commands';
import type {
  ConnectionStatus,
  DeviceInfo,
  DeviceMode,
  DeviceSession,
  TerminalEntry,
} from '../types/adb';

interface TerminalViewProps {
  sessions: DeviceSession[];
  activeSessionId: string | null;
  splitView: boolean;
  onSelectSession: (sessionId: string) => void;
  onCloseSession: (sessionId: string) => void;
  onToggleSplitView: () => void;
  // Fallback local shell when no devices are connected
  localEntries: TerminalEntry[];
  localInputValue: string;
  onLocalInputChange: (val: string) => void;
  onLocalSubmit: (cmd: string) => void;
  onLocalClear: () => void;
  // Per-session handlers
  commandHistory: string[];
  onSessionInputChange: (sessionId: string, val: string) => void;
  onSessionSubmit: (sessionId: string, cmd: string) => void;
  onSessionAbort: (sessionId: string) => void;
  onSessionClear: (sessionId: string) => void;
  onSessionToggleInteractive: (sessionId: string) => void;
  onOpenConnect: () => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('it-IT', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function modeDisplayLabel(mode?: DeviceMode): string {
  if (mode === 'fastboot') return 'Fastboot';
  if (mode === 'fastbootd') return 'Fastbootd';
  if (mode === 'recovery') return 'Recovery';
  if (mode === 'sideload') return 'Sideload';
  return 'Sistema';
}

interface ShellPaneProps {
  title: string;
  serial?: string;
  transport?: 'usb' | 'wireless';
  mode?: DeviceMode;
  status: ConnectionStatus;
  deviceInfo: DeviceInfo | null;
  entries: TerminalEntry[];
  interactiveShell: boolean;
  isStreaming: boolean;
  commandHistory: string[];
  inputValue: string;
  compact?: boolean;
  isFocused?: boolean;
  onFocusPane?: () => void;
  onInputChange: (val: string) => void;
  onSubmit: (cmd: string) => void;
  onAbort?: () => void;
  onClear: () => void;
  onToggleInteractive?: () => void;
  onClosePane?: () => void;
  onOpenConnect: () => void;
}

function ShellPane({
  title,
  serial,
  transport,
  mode = 'system',
  status,
  deviceInfo,
  entries,
  interactiveShell,
  isStreaming,
  commandHistory,
  inputValue,
  compact = false,
  isFocused = false,
  onFocusPane,
  onInputChange,
  onSubmit,
  onAbort,
  onClear,
  onToggleInteractive,
  onClosePane,
  onOpenConnect,
}: ShellPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [showTimestamps, setShowTimestamps] = useState(false);
  const [copied, setCopied] = useState(false);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [draftBeforeHistory, setDraftBeforeHistory] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);

  const isConnected = status === 'connected';
  const isFastboot = mode === 'fastboot' || mode === 'fastbootd';
  const promptLabel = isFastboot ? 'fastboot>' : interactiveShell ? '$' : 'adb>';

  useEffect(() => {
    if (!autoScroll) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries, autoScroll]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScroll(distance < 48);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setAutoScroll(true);
  };

  const suggestion = useMemo(() => {
    if (interactiveShell) return '';
    const trimmed = inputValue;
    if (!trimmed || trimmed.length < 2) return '';
    const pool = isFastboot ? FASTBOOT_AUTOCOMPLETE_SUGGESTIONS : AUTOCOMPLETE_SUGGESTIONS;
    const match = pool.find(
      (s) => s.toLowerCase().startsWith(trimmed.toLowerCase()) && s !== trimmed
    );
    return match || '';
  }, [inputValue, interactiveShell, isFastboot]);

  const handleCopyLog = async () => {
    const plain = entries
      .map((entry) => {
        const prefix = showTimestamps ? `[${formatTime(entry.timestamp)}] ` : '';
        return `${prefix}${entry.kind === 'command' ? `${promptLabel} ` : ''}${entry.text}`;
      })
      .join('\n');
    try {
      await navigator.clipboard.writeText(plain);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleExportLog = () => {
    const plain = entries
      .map((entry) => `[${formatTime(entry.timestamp)}] ${entry.kind.toUpperCase()}: ${entry.text}`)
      .join('\n');
    const blob = new Blob([plain], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = (serial || 'adb').replace(/[^a-zA-Z0-9_-]/g, '_');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `adb-${slug}-${stamp}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onFocusPane?.();
    const cmd = inputValue;
    if (!cmd.trim() && !interactiveShell) return;
    onSubmit(cmd);
    onInputChange('');
    setHistoryIndex(-1);
    setDraftBeforeHistory('');
    setAutoScroll(true);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab' && suggestion) {
      e.preventDefault();
      onInputChange(suggestion);
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      onClear();
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      if ((isStreaming || interactiveShell) && onAbort) {
        e.preventDefault();
        onAbort();
        return;
      }
    }

    if (e.key === 'ArrowUp') {
      if (commandHistory.length === 0) return;
      e.preventDefault();
      if (historyIndex === -1) {
        setDraftBeforeHistory(inputValue);
      }
      const nextIdx = Math.min(historyIndex + 1, commandHistory.length - 1);
      setHistoryIndex(nextIdx);
      onInputChange(commandHistory[commandHistory.length - 1 - nextIdx]);
      return;
    }

    if (e.key === 'ArrowDown') {
      if (historyIndex === -1) return;
      e.preventDefault();
      const nextIdx = historyIndex - 1;
      setHistoryIndex(nextIdx);
      if (nextIdx === -1) {
        onInputChange(draftBeforeHistory);
      } else {
        onInputChange(commandHistory[commandHistory.length - 1 - nextIdx]);
      }
    }
  };

  const summary = isConnected
    ? `${deviceInfo?.model || title}${serial ? ` · ${serial}` : ''}`
    : status === 'authorizing'
      ? `${title} · Autorizzazione richiesta`
      : status === 'connecting'
        ? `${title} · Connessione in corso`
        : 'Nessun dispositivo connesso';

  return (
    <div
      onMouseDown={() => onFocusPane?.()}
      className={`flex min-h-0 flex-1 flex-col bg-[#0B0F14] ${
        compact
          ? `overflow-hidden rounded-lg border transition-colors ${
              isFocused ? 'border-emerald-500/50' : 'border-slate-800/90'
            }`
          : 'h-full'
      }`}
    >
      {/* Pane toolbar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#111720]/70 ${
          compact ? 'px-3 py-2' : 'px-4 py-2.5 sm:px-6'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-400">
          <span
            className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
              isConnected
                ? 'bg-emerald-400'
                : status === 'authorizing' || status === 'connecting'
                  ? 'bg-amber-400'
                  : 'bg-slate-600'
            }`}
            aria-hidden="true"
          />
          {transport === 'wireless' && <Wifi className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
          {transport === 'usb' && <Usb className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
          <span className="truncate font-mono tabular-nums text-slate-200">{summary}</span>
          {isConnected && mode !== 'system' && (
            <>
              <span className="text-slate-700" aria-hidden="true">
                ·
              </span>
              <span className="shrink-0 font-medium text-amber-300">{modeDisplayLabel(mode)}</span>
            </>
          )}
          {interactiveShell && !isFastboot && (
            <>
              <span className="text-slate-700" aria-hidden="true">
                ·
              </span>
              <span className="shrink-0 font-medium text-emerald-400">Shell</span>
            </>
          )}
          {isStreaming && (
            <>
              <span className="text-slate-700" aria-hidden="true">
                ·
              </span>
              <span className="shrink-0 text-amber-300">Attivo</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1">
          {(isStreaming || interactiveShell) && onAbort && (
            <button
              type="button"
              onClick={onAbort}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 text-xs font-medium text-red-200 transition-colors hover:bg-red-500/20 whitespace-nowrap shrink-0"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              Stop
            </button>
          )}

          {onToggleInteractive && !isFastboot && mode !== 'sideload' && (
            <button
              type="button"
              onClick={onToggleInteractive}
              disabled={!isConnected}
              title="Apri o chiudi shell interattiva continua"
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:cursor-not-allowed disabled:opacity-40 ${
                interactiveShell
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:bg-slate-800 hover:text-slate-100'
              }`}
            >
              <TerminalSquare className="h-3 w-3" />
              {!compact && <span className="hidden sm:inline">Shell</span>}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowTimestamps((v) => !v)}
            title="Mostra o nascondi l'orario"
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showTimestamps
                ? 'border-slate-600 bg-slate-800 text-slate-100'
                : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Clock className="h-3 w-3" />
            {!compact && <span className="hidden md:inline">Ora</span>}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyLog()}
            disabled={entries.length === 0}
            title="Copia log di questa shell"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-800 bg-slate-900/60 px-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {!compact && <span className="hidden md:inline">{copied ? 'Copiato' : 'Copia'}</span>}
          </button>

          {!compact && (
            <button
              type="button"
              onClick={handleExportLog}
              disabled={entries.length === 0}
              title="Esporta output come .txt"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-800 bg-slate-900/60 px-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Download className="h-3 w-3" />
              <span className="hidden lg:inline">Esporta</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClear}
            disabled={entries.length === 0}
            title="Pulisci questa shell (Ctrl+L)"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-800 bg-slate-900/60 px-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3 w-3" />
            {!compact && <span className="hidden sm:inline">Pulisci</span>}
          </button>

          {compact && onClosePane && (
            <button
              type="button"
              onClick={onClosePane}
              title="Disconnetti questo dispositivo"
              aria-label={`Disconnetti ${title}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-800 bg-slate-900/60 text-slate-400 transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 shrink-0"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Output area */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          onClick={() => {
            onFocusPane?.();
            const sel = window.getSelection();
            if (!sel || sel.toString().length === 0) {
              inputRef.current?.focus();
            }
          }}
          className={`terminal-scroll h-full overflow-y-auto font-mono leading-[1.6] ${
            compact ? 'px-3 py-3 text-[12px]' : 'px-4 py-4 text-[13px] sm:px-6'
          }`}
        >
          {entries.length === 0 ? (
            <div className="flex h-full min-h-[160px] max-w-xl flex-col items-start justify-center">
              <h2
                className={`font-sans font-semibold tracking-tight text-slate-100 ${
                  compact ? 'text-base' : 'text-xl'
                }`}
              >
                {isConnected ? `Shell pronta per ${deviceInfo?.model || title}` : 'Terminale ADB pronto'}
              </h2>
              <p className="mt-1.5 font-sans text-xs leading-relaxed text-slate-400 sm:text-sm">
                {isConnected ? (
                  <>
                    Digita un comando per inviarlo esclusivamente a{' '}
                    <code className="font-mono text-emerald-400">{serial || title}</code>.
                  </>
                ) : (
                  <>
                    Collega uno o più dispositivi Android tramite USB o wireless: ognuno riceverà
                    la propria shell indipendente.
                  </>
                )}
              </p>

              {!isConnected && (
                <div className="mt-4 flex flex-wrap items-center gap-2 font-sans">
                  <button
                    type="button"
                    onClick={onOpenConnect}
                    className="inline-flex h-9 items-center rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 whitespace-nowrap"
                  >
                    Connect
                  </button>
                  <button
                    type="button"
                    onClick={() => onSubmit('adb devices')}
                    className="inline-flex h-9 items-center rounded-lg border border-slate-800 bg-[#111720] px-3 font-mono text-xs text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100 whitespace-nowrap"
                  >
                    adb devices
                  </button>
                  <button
                    type="button"
                    onClick={() => onSubmit('help')}
                    className="inline-flex h-9 items-center rounded-lg border border-slate-800 bg-[#111720] px-3 font-mono text-xs text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100 whitespace-nowrap"
                  >
                    help
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1 pb-3">
              {entries.map((entry) => {
                const timeCell = showTimestamps ? (
                  <span className="mr-2.5 shrink-0 select-none text-[11px] tabular-nums text-slate-600">
                    {formatTime(entry.timestamp)}
                  </span>
                ) : null;

                if (entry.kind === 'command') {
                  return (
                    <div
                      key={entry.id}
                      className="mt-2 flex items-start text-slate-100 first:mt-0"
                    >
                      {timeCell}
                      <span className="mr-2 shrink-0 select-none font-semibold text-emerald-400">
                        {promptLabel}
                      </span>
                      <span className="whitespace-pre-wrap break-all font-medium">{entry.text}</span>
                    </div>
                  );
                }

                if (entry.kind === 'stderr') {
                  return (
                    <div key={entry.id} className="flex items-start text-red-300">
                      {timeCell}
                      <span className="whitespace-pre-wrap break-words">{entry.text}</span>
                    </div>
                  );
                }

                if (entry.kind === 'auth') {
                  return (
                    <div key={entry.id} className="flex items-start text-amber-300">
                      {timeCell}
                      <span className="whitespace-pre-wrap break-words">{entry.text}</span>
                    </div>
                  );
                }

                if (entry.kind === 'success') {
                  return (
                    <div key={entry.id} className="flex items-start text-emerald-300">
                      {timeCell}
                      <span className="whitespace-pre-wrap break-words">{entry.text}</span>
                    </div>
                  );
                }

                if (entry.kind === 'info') {
                  return (
                    <div key={entry.id} className="flex items-start text-slate-400">
                      {timeCell}
                      <span className="whitespace-pre-wrap break-words">{entry.text}</span>
                    </div>
                  );
                }

                return (
                  <div key={entry.id} className="flex items-start text-slate-200">
                    {timeCell}
                    <span className="whitespace-pre-wrap break-words">{entry.text}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {!autoScroll && entries.length > 0 && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-3 right-4 inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-[#111720]/95 px-2.5 text-[11px] font-medium text-slate-200 shadow-lg hover:bg-slate-800"
          >
            <ArrowDown className="h-3 w-3" />
            In fondo
          </button>
        )}
      </div>

      {/* Input bar */}
      <form
        onSubmit={handleFormSubmit}
        className={`border-t border-slate-800/80 bg-[#0D1219] ${
          compact ? 'px-3 py-2' : 'px-4 py-3 sm:px-6'
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className="shrink-0 select-none font-mono text-xs font-semibold text-emerald-400 sm:text-sm"
            aria-hidden="true"
          >
            {promptLabel}
          </span>

          <div className="relative min-w-0 flex-1">
            {suggestion && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre font-mono text-slate-600 ${
                  compact ? 'text-xs' : 'text-sm'
                }`}
              >
                <span className="invisible">{inputValue}</span>
                <span>{suggestion.slice(inputValue.length)}</span>
              </span>
            )}
            <input
              ref={inputRef}
              type="text"
              value={inputValue}
              onChange={(e) => {
                onInputChange(e.target.value);
                setHistoryIndex(-1);
              }}
              onFocus={() => onFocusPane?.()}
              onKeyDown={handleKeyDown}
              autoFocus={!compact}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              aria-label={`Inserisci comando ${isFastboot ? 'Fastboot' : 'ADB'} per ${title}`}
              placeholder={
                isFastboot
                  ? 'Comando fastboot (es. getvar all, reboot bootloader, help)...'
                  : interactiveShell
                    ? 'Comando shell (es. ls, exit)...'
                    : compact
                      ? `Comando per ${title}...`
                      : 'Scrivi un comando (es. adb shell getprop, adb logcat, help)...'
              }
              className={`relative w-full bg-transparent py-1 font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none ${
                compact ? 'text-xs' : 'text-sm'
              }`}
            />
          </div>

          <button
            type="submit"
            disabled={!inputValue.trim() && !interactiveShell}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500 whitespace-nowrap ${
              compact ? 'h-8 px-2.5 text-[11px]' : 'h-9 px-3.5 text-xs'
            }`}
          >
            <SendHorizontal className="h-3.5 w-3.5" />
            Invia
          </button>
        </div>

        {!compact && (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>
              Invio esegue · ↑/↓ cronologia · Tab autocompleta · Ctrl+C interrompi · Ctrl+L pulisci
            </span>
            {commandHistory.length > 0 && (
              <span className="font-mono tabular-nums">{commandHistory.length} comandi salvati</span>
            )}
          </div>
        )}
      </form>
    </div>
  );
}

export function TerminalView({
  sessions,
  activeSessionId,
  splitView,
  onSelectSession,
  onCloseSession,
  onToggleSplitView,
  localEntries,
  localInputValue,
  onLocalInputChange,
  onLocalSubmit,
  onLocalClear,
  commandHistory,
  onSessionInputChange,
  onSessionSubmit,
  onSessionAbort,
  onSessionClear,
  onSessionToggleInteractive,
  onOpenConnect,
}: TerminalViewProps) {
  const activeSession =
    sessions.find((s) => s.id === activeSessionId) || sessions[0] || null;

  const showSplit = splitView && sessions.length >= 2;

  return (
    <section
      aria-label="Terminale ADB multi-dispositivo"
      className="flex h-full min-h-0 flex-1 flex-col bg-[#0B0F14]"
    >
      {/* Dedicated shell tab strip when 1+ devices are connected */}
      {sessions.length > 0 && (
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0E131B] px-2 sm:px-3">
          <div
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
            role="tablist"
            aria-label="Shell dei dispositivi collegati"
          >
            {sessions.map((s) => {
              const isSelected = activeSession?.id === s.id;
              const name = s.deviceInfo?.model || s.label;
              return (
                <div
                  key={s.id}
                  className={`group flex h-8 max-w-[230px] shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors ${
                    isSelected
                      ? 'border-slate-700 bg-[#18202C] text-slate-100'
                      : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => onSelectSession(s.id)}
                    className="flex min-w-0 items-center gap-1.5 text-left"
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        s.status === 'connected'
                          ? 'bg-emerald-400'
                          : s.status === 'authorizing' || s.status === 'connecting'
                            ? 'bg-amber-400'
                            : 'bg-slate-600'
                      }`}
                      aria-hidden="true"
                    />
                    {s.transport === 'wireless' ? (
                      <Wifi className="h-3 w-3 shrink-0 text-slate-400" />
                    ) : (
                      <Usb className="h-3 w-3 shrink-0 text-slate-400" />
                    )}
                    <span className="truncate font-medium">{name}</span>
                    {s.mode !== 'system' && (
                      <span className="shrink-0 font-mono text-[10px] text-amber-300">
                        · {modeDisplayLabel(s.mode)}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseSession(s.id);
                    }}
                    title={`Disconnetti ${name}`}
                    aria-label={`Disconnetti ${name}`}
                    className="ml-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-700/70 hover:text-red-300"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              onClick={onOpenConnect}
              title="Collega un altro dispositivo senza disconnettere quelli attivi"
              aria-label="Aggiungi un altro dispositivo"
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-slate-400 transition-colors hover:bg-slate-800/70 hover:text-emerald-300 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Aggiungi</span>
            </button>
          </div>

          {sessions.length >= 2 && (
            <button
              type="button"
              onClick={onToggleSplitView}
              title={
                showSplit
                  ? 'Mostra solo la shell selezionata'
                  : 'Affianca le shell di tutti i dispositivi collegati'
              }
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                showSplit
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'border-slate-700 bg-[#111720] text-slate-300 hover:bg-slate-800 hover:text-slate-100'
              }`}
            >
              {showSplit ? (
                <>
                  <SquareTerminal className="h-3.5 w-3.5" />
                  <span>Singola</span>
                </>
              ) : (
                <>
                  <Columns2 className="h-3.5 w-3.5" />
                  <span>Affianca shell ({sessions.length})</span>
                </>
              )}
            </button>
          )}
        </div>
      )}

      {/* Shell workspace body */}
      {sessions.length === 0 ? (
        <ShellPane
          title="Locale"
          status="disconnected"
          deviceInfo={null}
          entries={localEntries}
          interactiveShell={false}
          isStreaming={false}
          commandHistory={commandHistory}
          inputValue={localInputValue}
          onInputChange={onLocalInputChange}
          onSubmit={onLocalSubmit}
          onClear={onLocalClear}
          onOpenConnect={onOpenConnect}
        />
      ) : showSplit ? (
        <div
          className={`grid min-h-0 flex-1 gap-2.5 overflow-y-auto p-2.5 ${
            sessions.length === 2
              ? 'grid-cols-1 xl:grid-cols-2'
              : 'grid-cols-1 md:grid-cols-2'
          }`}
        >
          {sessions.map((s) => (
            <div key={s.id} className="flex min-h-[280px] flex-col">
              <ShellPane
                compact
                title={s.label}
                serial={s.serial}
                transport={s.transport}
                mode={s.mode}
                status={s.status}
                deviceInfo={s.deviceInfo}
                entries={s.entries}
                interactiveShell={s.interactiveShellActive}
                isStreaming={s.isStreaming}
                commandHistory={commandHistory}
                inputValue={s.inputValue}
                isFocused={activeSession?.id === s.id}
                onFocusPane={() => onSelectSession(s.id)}
                onInputChange={(val) => onSessionInputChange(s.id, val)}
                onSubmit={(cmd) => onSessionSubmit(s.id, cmd)}
                onAbort={() => onSessionAbort(s.id)}
                onClear={() => onSessionClear(s.id)}
                onToggleInteractive={() => onSessionToggleInteractive(s.id)}
                onClosePane={() => onCloseSession(s.id)}
                onOpenConnect={onOpenConnect}
              />
            </div>
          ))}
        </div>
      ) : activeSession ? (
        <ShellPane
          title={activeSession.label}
          serial={activeSession.serial}
          transport={activeSession.transport}
          mode={activeSession.mode}
          status={activeSession.status}
          deviceInfo={activeSession.deviceInfo}
          entries={activeSession.entries}
          interactiveShell={activeSession.interactiveShellActive}
          isStreaming={activeSession.isStreaming}
          commandHistory={commandHistory}
          inputValue={activeSession.inputValue}
          onInputChange={(val) => onSessionInputChange(activeSession.id, val)}
          onSubmit={(cmd) => onSessionSubmit(activeSession.id, cmd)}
          onAbort={() => onSessionAbort(activeSession.id)}
          onClear={() => onSessionClear(activeSession.id)}
          onToggleInteractive={() => onSessionToggleInteractive(activeSession.id)}
          onOpenConnect={onOpenConnect}
        />
      ) : null}
    </section>
  );
}
