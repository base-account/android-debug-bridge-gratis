import type { AdbClientLike, RootStatus, SystemAppEntry } from '../types/adb';

const PACKAGE_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const SAFE_APK_PATH_REGEX = /^\/(system|product|system_ext|vendor|odm|data)\/[a-zA-Z0-9._/@+-]+\.apk$/;

const PROTECTED_PACKAGES = new Set<string>([
  'android',
  'com.android.systemui',
  'com.android.settings',
  'com.android.shell',
  'com.android.phone',
  'com.android.server.telecom',
  'com.android.providers.settings',
  'com.android.providers.telephony',
  'com.android.packageinstaller',
  'com.google.android.packageinstaller',
  'com.android.permissioncontroller',
  'com.google.android.permissioncontroller',
  'com.android.keychain',
  'com.android.ext.services',
  'com.google.android.ext.services',
  'com.android.networkstack',
  'com.google.android.networkstack',
]);

export function isValidPackageName(pkg: string): boolean {
  const trimmed = pkg.trim();
  return trimmed.length > 0 && trimmed.length <= 200 && PACKAGE_NAME_REGEX.test(trimmed);
}

export function isProtectedPackage(pkg: string): boolean {
  return PROTECTED_PACKAGES.has(pkg.trim());
}

export function isSafeSystemApkPath(apkPath: string): boolean {
  if (!SAFE_APK_PATH_REGEX.test(apkPath)) return false;
  if (apkPath.includes('..') || apkPath.includes('//')) return false;
  return (
    apkPath.startsWith('/system/') ||
    apkPath.startsWith('/product/') ||
    apkPath.startsWith('/system_ext/') ||
    apkPath.startsWith('/vendor/') ||
    apkPath.startsWith('/odm/')
  );
}

function getPartition(apkPath: string): SystemAppEntry['partition'] {
  if (apkPath.startsWith('/system_ext/')) return '/system_ext';
  if (apkPath.startsWith('/system/')) return '/system';
  if (apkPath.startsWith('/product/')) return '/product';
  if (apkPath.startsWith('/vendor/')) return '/vendor';
  if (apkPath.startsWith('/odm/')) return '/odm';
  return 'Altro';
}

function getParentAppDir(apkPath: string): string | null {
  const parts = apkPath.split('/');
  if (parts.length < 4) return null;
  parts.pop();
  const dir = parts.join('/');
  // Only allow directories strictly under app/ or priv-app/ (never remove entire /system/app!)
  if (/^\/(system|product|system_ext|vendor|odm)(\/system)?\/(app|priv-app)\/[^/]+$/.test(dir)) {
    return dir;
  }
  return null;
}

function getMountPointForPath(apkPath: string): string {
  if (apkPath.startsWith('/system_ext/')) return '/system_ext';
  if (apkPath.startsWith('/product/')) return '/product';
  if (apkPath.startsWith('/vendor/')) return '/vendor';
  if (apkPath.startsWith('/odm/')) return '/odm';
  return '/';
}

/**
 * Verifies real root privileges on the connected Android device via `su -c id`.
 * Also detects Magisk modules support for systemless replacement on read-only partitions.
 */
export async function checkRootAccess(client: AdbClientLike): Promise<RootStatus> {
  try {
    const idOut = await client.execShell('su -c id 2>&1', 8000);
    const hasRoot = /uid=0\(root\)|\buid=0\b/.test(idOut);

    if (!hasRoot) {
      return {
        checked: true,
        hasRoot: false,
        identity: idOut.trim() || 'nessuna risposta da su',
        hasMagisk: false,
        detail:
          /not found|inaccessible/i.test(idOut)
            ? 'Binario "su" non trovato: questo dispositivo non sembra avere permessi di root.'
            : /denied|permission/i.test(idOut)
              ? 'Accesso root negato. Concedi il permesso nella finestra Magisk/KernelSU/SuperSU sul telefono e riprova.'
              : 'Impossibile ottenere uid=0 (root) sul dispositivo collegato.',
      };
    }

    const magiskOut = await client.execShell(
      'su -c "[ -d /data/adb/modules ] && echo MAGISK_OK || echo NO_MAGISK" 2>/dev/null',
      5000
    );
    const hasMagisk = magiskOut.includes('MAGISK_OK');

    return {
      checked: true,
      hasRoot: true,
      identity: idOut.trim().split(/\r?\n/)[0] || 'uid=0(root)',
      hasMagisk,
      detail: hasMagisk
        ? 'Permessi di root verificati (uid=0). Magisk rilevato per gestione systemless su partizioni in sola lettura.'
        : 'Permessi di root verificati (uid=0).',
    };
  } catch (err) {
    return {
      checked: true,
      hasRoot: false,
      identity: '',
      hasMagisk: false,
      detail:
        err instanceof Error
          ? err.message
          : 'Errore durante la verifica dei permessi di root.',
    };
  }
}

/**
 * Fetches real system packages, their APK paths, disabled state, and whether updated on /data.
 */
export async function fetchSystemApps(client: AdbClientLike): Promise<SystemAppEntry[]> {
  const [sysRaw, disabledRaw] = await Promise.all([
    client.execShell('pm list packages -s -f 2>/dev/null', 15000),
    client.execShell('pm list packages -d 2>/dev/null', 10000),
  ]);

  const disabledSet = new Set<string>();
  for (const line of disabledRaw.split(/\r?\n/)) {
    const m = line.trim().match(/^package:(.+)$/);
    if (m) disabledSet.add(m[1].trim());
  }

  const apps: SystemAppEntry[] = [];
  const seen = new Set<string>();

  for (const line of sysRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('package:')) continue;
    const body = trimmed.slice('package:'.length);
    const lastEq = body.lastIndexOf('=');
    if (lastEq <= 0) continue;

    const apkPath = body.slice(0, lastEq).trim();
    const packageName = body.slice(lastEq + 1).trim();
    if (!packageName || seen.has(packageName)) continue;
    seen.add(packageName);

    apps.push({
      packageName,
      apkPath,
      partition: getPartition(apkPath),
      disabled: disabledSet.has(packageName),
      isProtected: isProtectedPackage(packageName),
      isUpdatedOnData: apkPath.startsWith('/data/app/'),
    });
  }

  apps.sort((a, b) => a.packageName.localeCompare(b.packageName));
  return apps;
}

export async function setSystemAppDisabled(
  client: AdbClientLike,
  packageName: string,
  disable: boolean
): Promise<string> {
  if (!isValidPackageName(packageName)) {
    throw new Error(`Nome pacchetto non valido: "${packageName}".`);
  }
  if (disable && isProtectedPackage(packageName)) {
    throw new Error(
      `Il pacchetto "${packageName}" è essenziale per Android e non può essere disattivato da questa console.`
    );
  }

  // Re-verify root right before executing the privileged command
  const rootCheck = await checkRootAccess(client);
  if (!rootCheck.hasRoot) {
    throw new Error(`Operazione bloccata: permessi di root richiesti. ${rootCheck.detail}`);
  }

  const verb = disable ? 'disable' : 'enable';
  const cmd = `su -c 'pm ${verb} ${packageName}' 2>&1`;
  const output = await client.execShell(cmd, 15000);

  if (/SecurityException|Error:|Exception|Failure|Unknown package/i.test(output)) {
    throw new Error(output || `Impossibile eseguire pm ${verb} su ${packageName}.`);
  }

  return output || `Stato aggiornato (${disable ? 'disattivata' : 'riattivata'}).`;
}

export interface ConvertResult {
  success: boolean;
  mode: 'remount' | 'magisk' | 'failed';
  requiresReboot: boolean;
  message: string;
  logs: string[];
}

/**
 * Converts a system app into a regular user app using verified root privileges.
 * 1. Verifies root (uid=0)
 * 2. Copies APK(s) from the system partition into /data/local/tmp staging dir
 * 3. Removes the system folder via RW remount OR creates a Magisk .replace module on read-only ROMs
 * 4. Reinstalls the APK(s) as a standard user app via `pm install -r`
 */
export async function convertSystemAppToUserApp(
  client: AdbClientLike,
  packageName: string,
  onLog?: (line: string) => void
): Promise<ConvertResult> {
  const logs: string[] = [];
  const log = (line: string) => {
    logs.push(line);
    onLog?.(line);
  };

  if (!isValidPackageName(packageName)) {
    throw new Error(`Nome pacchetto non valido: "${packageName}".`);
  }
  if (isProtectedPackage(packageName)) {
    throw new Error(
      `Il pacchetto "${packageName}" è essenziale per l'avvio di Android e non può essere convertito.`
    );
  }

  log(`[1/4] Verifica permessi di root per ${packageName}...`);
  const rootStatus = await checkRootAccess(client);
  if (!rootStatus.hasRoot) {
    throw new Error(`Operazione bloccata: permessi di root richiesti. ${rootStatus.detail}`);
  }
  log(`Root confermato: ${rootStatus.identity}`);

  // Fetch exact APK path(s) from package manager
  const pmPathRaw = await client.execShell(`su -c 'pm path ${packageName}' 2>&1`, 10000);
  const apkPaths = pmPathRaw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('package:'))
    .map((l) => l.slice('package:'.length).trim())
    .filter((p) => SAFE_APK_PATH_REGEX.test(p));

  if (apkPaths.length === 0) {
    throw new Error(`Impossibile trovare i file APK per ${packageName}.`);
  }

  // Locate original system path (in case app is already updated in /data/app)
  const systemApkPath = apkPaths.find((p) => isSafeSystemApkPath(p));
  if (!systemApkPath) {
    // Package paths are already only in /data/app/ — check original path via dumpsys
    const codePathRaw = await client.execShell(
      `su -c 'dumpsys package ${packageName} | grep -m1 "codePath="' 2>/dev/null`,
      10000
    );
    log(`Info percorsi attuali: ${apkPaths.join(', ')}`);
    if (codePathRaw) log(codePathRaw);
    throw new Error(
      `I file APK di "${packageName}" risultano già su /data/app (app aggiornata o già convertita). Disinstalla prima gli aggiornamenti se desideri rimuovere la copia di sistema originale.`
    );
  }

  const systemAppDir = getParentAppDir(systemApkPath);
  if (!systemAppDir) {
    throw new Error(
      `Percorso di sistema non supportato per rimozione automatica: ${systemApkPath}`
    );
  }

  const safeSlug = packageName.replace(/[^a-zA-Z0-9_]/g, '_');
  const stageDir = `/data/local/tmp/adb_conv_${safeSlug}`;
  const backupDir = `/data/local/tmp/adb_backup_${safeSlug}`;
  const mountPoint = getMountPointForPath(systemApkPath);

  // Step 2: Copy APK(s) to temporary staging directory
  log(`[2/4] Copia di sicurezza APK in ${stageDir}...`);
  const copyScript = [
    `rm -rf '${stageDir}'`,
    `mkdir -p '${stageDir}'`,
    ...apkPaths.map((p, i) => `cp '${p}' '${stageDir}/pkg_${i}.apk'`),
    `chmod 644 '${stageDir}'/*.apk`,
    `ls -l '${stageDir}'`,
  ].join(' && ');
  const copyOut = await client.execShell(`su -c "${copyScript}" 2>&1`, 30000);
  log(copyOut || 'APK copiati.');
  if (/No such file|Permission denied|cannot create|Read-only/i.test(copyOut)) {
    throw new Error(`Copia APK fallita: ${copyOut}`);
  }

  // Step 3: Attempt RW remount & backup+removal OR Magisk systemless .replace
  log(`[3/4] Rimozione copia di sistema da ${systemAppDir}...`);
  let removalMode: 'remount' | 'magisk' | 'failed' = 'failed';
  let requiresReboot = true;

  const remountOut = await client.execShell(
    `su -c "mount -o rw,remount '${mountPoint}' 2>&1 && test -w '${systemAppDir}' && echo RW_OK || echo RW_FAIL"`,
    10000
  );

  if (remountOut.includes('RW_OK')) {
    const removeScript = [
      `mkdir -p '${backupDir}'`,
      `cp -r '${systemAppDir}' '${backupDir}/'`,
      `rm -rf '${systemAppDir}'`,
      `mount -o ro,remount '${mountPoint}' 2>/dev/null || true`,
      `echo REMOVED_OK`,
    ].join(' && ');
    const rmOut = await client.execShell(`su -c "${removeScript}" 2>&1`, 20000);
    log(rmOut);
    if (rmOut.includes('REMOVED_OK')) {
      removalMode = 'remount';
      log(`Backup originale salvato in ${backupDir}`);
    }
  } else {
    log(`Partizione ${mountPoint} in sola lettura (${remountOut.trim()}).`);
    if (rootStatus.hasMagisk) {
      log('Uso modalità systemless Magisk (.replace) per nascondere l’app di sistema...');
      const modDir = `/data/adb/modules/adb_userapp_${safeSlug}`;
      const relDir = systemAppDir.startsWith('/system/')
        ? systemAppDir
        : `/system${systemAppDir}`;
      const magiskScript = [
        `mkdir -p '${modDir}${relDir}'`,
        `touch '${modDir}${relDir}/.replace'`,
        `printf 'id=adb_userapp_%s\\nname=Convert %s\\nversion=1.0\\nversionCode=1\\nauthor=ADB Console\\ndescription=Nasconde %s dalla partizione di sistema\\n' '${safeSlug}' '${packageName}' '${packageName}' > '${modDir}/module.prop'`,
        `echo MAGISK_MODULE_OK`,
      ].join(' && ');
      const magOut = await client.execShell(`su -c "${magiskScript}" 2>&1`, 15000);
      log(magOut);
      if (magOut.includes('MAGISK_MODULE_OK')) {
        removalMode = 'magisk';
        log(`Modulo Magisk creato in ${modDir}`);
      }
    }
  }

  if (removalMode === 'failed') {
    await client.execShell(`su -c "rm -rf '${stageDir}'" 2>/dev/null`, 8000);
    return {
      success: false,
      mode: 'failed',
      requiresReboot: false,
      message:
        `La partizione di sistema (${mountPoint}) è in sola lettura (EROFS / dm-verity) e Magisk non è stato rilevato. ` +
        `Non è possibile rimuovere fisicamente "${packageName}" da sistema senza Magisk; puoi comunque disattivarla con i permessi di root.`,
      logs,
    };
  }

  // Step 4: Reinstall staged APK(s) as a standard user app
  log('[4/4] Reinstallazione come app utente standard...');
  let installOut = '';
  if (apkPaths.length === 1) {
    installOut = await client.execShell(`pm install -r -d '${stageDir}/pkg_0.apk' 2>&1`, 30000);
  } else {
    // Split APK session install
    const createOut = await client.execShell('pm install-create -r -d 2>&1', 15000);
    const sidMatch = createOut.match(/\[(\d+)\]/);
    if (!sidMatch) {
      installOut = createOut;
    } else {
      const sid = sidMatch[1];
      let writeOk = true;
      for (let i = 0; i < apkPaths.length; i += 1) {
        const wOut = await client.execShell(
          `cat '${stageDir}/pkg_${i}.apk' | pm install-write ${sid} split_${i}.apk - 2>&1`,
          25000
        );
        if (!/Success/i.test(wOut)) {
          writeOk = false;
          installOut = wOut;
          break;
        }
      }
      if (writeOk) {
        installOut = await client.execShell(`pm install-commit ${sid} 2>&1`, 30000);
      } else {
        await client.execShell(`pm install-abandon ${sid} 2>/dev/null`, 8000);
      }
    }
  }
  log(installOut || 'Installazione terminata.');

  await client.execShell(`su -c "rm -rf '${stageDir}'" 2>/dev/null`, 8000);

  if (!/Success/i.test(installOut)) {
    return {
      success: false,
      mode: removalMode,
      requiresReboot,
      message:
        `La copia di sistema è stata gestita (${removalMode === 'magisk' ? 'modulo Magisk' : 'rimozione con backup'}), ` +
        `ma la reinstallazione come app utente ha restituito un avviso: ${installOut || 'nessun output'}. ` +
        (removalMode === 'remount' ? `Backup disponibile in ${backupDir}.` : 'Riavvia il dispositivo per verificare.'),
      logs,
    };
  }

  // Ensure package is enabled after conversion
  await client.execShell(`su -c 'pm enable ${packageName}' 2>/dev/null`, 8000);

  return {
    success: true,
    mode: removalMode,
    requiresReboot,
    message:
      removalMode === 'magisk'
        ? `"${packageName}" è stata reinstallata come app utente e nascosta da sistema tramite modulo Magisk. Riavvia il dispositivo per completare la conversione.`
        : `"${packageName}" è stata convertita in app utente (backup originale in ${backupDir}). Riavvia il dispositivo per completare la rimozione dalla cache di sistema.`,
    logs,
  };
}
