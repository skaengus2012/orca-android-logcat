# android Logcat

[English](README.md) | **한국어**

Android Studio의 Logcat을 Orca 오른쪽 사이드바에서 볼 수 있는 플러그인입니다. 로그는 `adb logcat`으로 받아옵니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
  <img src="docs/screenshot-light.png" width="880" alt="Logcat 패널: 기기·앱·레벨 선택, 필터, 툴바, 레벨별 색상의 로그, 선택한 크래시의 스택 트레이스" />
</picture>

- **선택**: 기기, 앱, 최소 레벨을 고를 수 있습니다. 앱과 레벨은 기기에서 걸러서 보냅니다.
- **필터**: 일반 단어와 `tag:` `message:` `pid:`를 쓸 수 있습니다. `=:`는 정확히 일치, `~:`는 정규식, 앞에 붙인 `-`는 제외이고, 공백이 있으면 따옴표로 묶습니다. 예: `tag:OkHttp -message:"200 OK"`
- **상세 보기**: 로그를 클릭하면 전체 메시지나 스택 트레이스가 열립니다.
- **툴바**: Android Studio와 같은 순서입니다. 지우기(기기의 로그 버퍼 포함), 일시정지, 재시작, 맨 아래로 스크롤, 스택 트레이스 위/아래로 이동, 자동 줄바꿈, 가져오기, 내보내기, 표시 형식, 패널 분할, Proguard 매핑, 스크린샷, 화면 녹화가 있습니다. 스크린샷과 녹화는 다운로드 폴더에 저장됩니다.
- **파일**: `threadtime` 형식의 텍스트로 내보냅니다. 가져올 때는 이 형식과 Android Studio의 `.logcat` 파일을 읽습니다.

레벨 색상은 Android Studio에서 선택한 에디터 색 구성표를 따르며, 직접 바꾼 색도 반영됩니다. 색은 패널을 열거나 다시 포커스할 때 읽습니다. 바꾼 색이 없으면 Android Studio의 기본 색상을 씁니다.

adb는 플러그인의 `adb path` 설정, `ANDROID_HOME`, 기본 SDK 폴더, `PATH`에서 찾습니다.

## 설치

```sh
orca plugin install skaengus2012/orca-android-logcat
```

## 전력 사용

adb는 패널이 화면에 보일 때만 실행됩니다. 다른 탭으로 전환하거나, 사이드바를 닫거나, 창이 숨겨지거나 가려지거나, 일시정지하면 약 6초 안에 플러그인이 띄운 adb 프로세스를 종료합니다. 패널을 다시 열면 그동안 놓친 로그를 기기의 버퍼에서 읽어 옵니다. 기기 연결은 주기적으로 확인하지 않고 `adb track-devices`로 감지합니다.

화면 녹화는 예외로, 패널이 보이지 않아도 최대 3분까지 계속됩니다. 공용 adb 서버는 Android Studio도 함께 쓰므로 종료하지 않습니다.

## 개발

`src/worker.ts`가 adb를 실행하고 `panel/`이 화면을 그립니다. 빌드 과정은 없습니다.

```sh
orca plugin test .
orca plugin dev watch .
orca plugin install .   # 수정한 뒤 설치본을 갱신할 때
```

## 라이선스

[MIT](LICENSE)
