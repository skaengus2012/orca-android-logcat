const en = {
  noDevice: 'No device. Logs start when a device or emulator connects.',
  noAdb: 'adb was not found. Set its path in the plugin settings.',
  noPackage: 'Not installed on this device: ', allApps: 'All apps', running: 'Running', installed: 'Installed',
  noLogs: 'No logs to show.', paused: 'Logcat is paused (adb stopped)', streaming: 'Streaming', waiting: 'Waiting for a device',
  retrying: 'Disconnected, retrying', lines: 'lines', dropped: 'skipped', filter: 'Filter: tag:MyTag -message:foo',
  close: 'Close', device: 'Device', app: 'App', level: 'Minimum level',
  clear: 'Clear Logcat (also on the device)', pause: 'Pause Logcat', resume: 'Resume Logcat', restart: 'Restart Logcat',
  end: 'Scroll to the End', up: 'Up the Stack Trace', down: 'Down the Stack Trace', wrap: 'Soft-Wrap',
  import: 'Import Logs from a File', export: 'Export Logs to a File', format: 'Configure Logcat Formatting Options',
  split: 'Split Panels', mapping: 'Load Proguard Mappings...', unmap: 'Remove Proguard mapping: ',
  screenshot: 'Take Screenshot', record: 'Record Screen (up to 3 min)', stopRecord: 'Stop Recording', isRecording: 'Recording',
  standard: 'Standard View', compact: 'Compact View', time: 'Show timestamp', date: 'Include date', process: 'Show process id',
  thread: 'Include thread id', tag: 'Show tag', showLevel: 'Show level', saved: 'Saved: ', recordFailed: 'Recording failed: ', keptOnDevice: 'The recording could not be copied. It is still on the device: ', file: 'File: ', failed: 'Failed: '
}
const ko = {
  noDevice: '연결된 기기가 없습니다. 기기나 에뮬레이터를 연결하면 자동으로 시작합니다.',
  noAdb: 'adb를 찾을 수 없습니다. 플러그인 설정에서 adb 경로를 지정하세요.',
  noPackage: '이 기기에 설치되지 않은 앱입니다: ', allApps: '모든 앱', running: '실행 중', installed: '설치됨',
  noLogs: '표시할 로그가 없습니다.', paused: '일시정지 (adb 중지됨)', streaming: '수신 중', waiting: '기기 대기 중',
  retrying: '연결이 끊겨 다시 시도합니다', lines: '줄', dropped: '줄 생략', filter: '필터: tag:MyTag -message:foo',
  close: '닫기', device: '기기', app: '앱', level: '최소 레벨',
  clear: 'Logcat 지우기 (기기 버퍼 포함)', pause: '일시정지', resume: '다시 시작', restart: 'Logcat 재시작',
  end: '맨 아래로 스크롤', up: '스택 트레이스 위로', down: '스택 트레이스 아래로', wrap: '자동 줄바꿈',
  import: '파일에서 로그 가져오기', export: '로그를 파일로 내보내기', format: '표시 형식 설정',
  split: '패널 분할', mapping: 'Proguard 매핑 불러오기...', unmap: 'Proguard 매핑 해제: ',
  screenshot: '스크린샷', record: '화면 녹화 (최대 3분)', stopRecord: '녹화 중지', isRecording: '녹화 중',
  standard: '표준 보기', compact: '간단히 보기', time: '시간 표시', date: '날짜 포함', process: '프로세스 ID 표시',
  thread: '스레드 ID 포함', tag: '태그 표시', showLevel: '레벨 표시', saved: '저장됨: ', recordFailed: '녹화 실패: ', keptOnDevice: '녹화 파일을 가져오지 못했습니다. 기기에 남아 있습니다: ', file: '파일: ', failed: '실패: '
}
export const t = orca.locale.startsWith('ko') ? ko : en

const icon = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`
const frame = '<path d="M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4"/>'
export const icons = {
  clear: icon('<path d="M4 6.5h16M9 6.5V4h6v2.5M6 6.5V20h12V6.5M10 10.5v6M14 10.5v6"/>'),
  pause: icon('<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>'),
  play: icon('<path d="M7 4l12 8-12 8z"/>'),
  restart: icon('<path d="M20 5v5h-5M19.5 10a8 8 0 1 0 .3 4"/>'),
  end: icon('<path d="M3 5h7M3 10h7M3 20h18M16 4v11M11.500 11l4.500 4.500 4.500-4.500"/>'),
  up: icon('<path d="M12 20V4M6 10l6-6 6 6"/>'),
  down: icon('<path d="M12 4v16M6 14l6 6 6-6"/>'),
  wrap: icon('<path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-5M15.500 15.500L13 18l2.500 2.500M3 18h6"/>'),
  import: icon('<path d="M4 10v10h12M20 4L10 14M10 7v7h7"/>'),
  export: icon('<path d="M4 10v10h12M10 14L20 4M13 4h7v7"/>'),
  format: icon('<path d="M3 6h9M16 6h5M3 12h3M10 12h11M3 18h9M16 18h5"/><circle cx="14" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="14" cy="18" r="2"/>'),
  split: icon('<path d="M4 4h16v16H4zM12 4v16"/>'),
  mapping: icon('<path d="M8 19H3V5h6l2 3h10v3"/><text x="9.500" y="21" font-size="11" font-weight="700" stroke="none" fill="var(--d)">a.b</text>'),
  screenshot: icon(frame + '<path d="M7.500 9.500h2l1-1.500h3l1 1.500h2V16h-9z"/><circle cx="12" cy="12.500" r="1.500"/>'),
  record: icon(frame + '<circle class="solid" cx="12" cy="12" r="4"/>'),
  close: icon('<path d="M6 6l12 12M18 6L6 18"/>')
}
