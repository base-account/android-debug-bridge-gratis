import type { DeviceInfo } from '../types/adb';

export const DEVICE_INFO_SHELL_SCRIPT = [
  'echo "__MANU__=$(getprop ro.product.manufacturer)"',
  'echo "__MODEL__=$(getprop ro.product.model)"',
  'echo "__DEV__=$(getprop ro.product.device)"',
  'echo "__VER__=$(getprop ro.build.version.release)"',
  'echo "__SDK__=$(getprop ro.build.version.sdk)"',
  'echo "__BUILD__=$(getprop ro.build.display.id)"',
  'echo "__ABI__=$(getprop ro.product.cpu.abi)"',
  'echo "__BATT_L__=$(dumpsys battery 2>/dev/null | grep -m1 "level:" | awk \'{print $2}\')"',
  'echo "__BATT_S__=$(dumpsys battery 2>/dev/null | grep -m1 "status:" | awk \'{print $2}\')"',
  'echo "__SIZE__=$(wm size 2>/dev/null | tail -n1)"',
  'echo "__DENS__=$(wm density 2>/dev/null | tail -n1)"',
  'echo "__DATA__=$(df -h /data 2>/dev/null | tail -n1)"',
  'echo "__IP__=$(ip -f inet addr show wlan0 2>/dev/null | grep -m1 inet | awk \'{print $2}\')"',
].join('; ');

export function parseDeviceInfo(
  raw: string,
  defaults: { serial: string; manufacturer?: string; model?: string; banner: string }
): DeviceInfo {
  const map = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    }
  }

  const battCode = map.get('__BATT_S__') || '';
  const battLabel =
    battCode === '2'
      ? 'In carica'
      : battCode === '3'
        ? 'In scarica'
        : battCode === '4'
          ? 'Non in carica'
          : battCode === '5'
            ? 'Carica completa'
            : '—';

  const sizeRaw = (map.get('__SIZE__') || '').replace(/^(Physical|Override) size:\s*/i, '');
  const densRaw = (map.get('__DENS__') || '').replace(/^(Physical|Override) density:\s*/i, '');
  const dataParts = (map.get('__DATA__') || '').split(/\s+/);
  const storageData =
    dataParts.length >= 4
      ? `${dataParts[2]} / ${dataParts[1]} (${dataParts[4] || dataParts[3]})`
      : '—';

  return {
    serial: defaults.serial,
    manufacturer: map.get('__MANU__') || defaults.manufacturer || '—',
    model: map.get('__MODEL__') || defaults.model || 'Dispositivo Android',
    device: map.get('__DEV__') || '—',
    androidVersion: map.get('__VER__') || '—',
    apiLevel: map.get('__SDK__') || '—',
    buildId: map.get('__BUILD__') || '—',
    architecture: map.get('__ABI__') || '—',
    batteryLevel: map.get('__BATT_L__') ? `${map.get('__BATT_L__')}%` : '—',
    batteryStatus: battLabel,
    screenResolution: sizeRaw || '—',
    screenDensity: densRaw ? `${densRaw} dpi` : '—',
    storageData,
    ipAddress: map.get('__IP__') || 'Non connesso',
    banner: defaults.banner,
  };
}
