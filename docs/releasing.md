# 쑤첩 정식 버전 배포

평소에는 `develop`에서 작업합니다. 푸시, `main` 병합, 릴리스 초안 작성 단계에서는 설치된 앱에 알림이 뜨지 않습니다. 정식 릴리스를 **Latest**로 공개하면 각 앱이 다음 확인 때 자기 운영체제의 최신 버전과 설치 버전을 비교합니다.

## 배포 대상 선택

GitHub **Actions → Prepare release → Run workflow**에서 `main`과 업데이트할 운영체제를 선택합니다. 변경된 파일로 대상을 추측하지 않습니다. 선택 항목은 기본적으로 모두 꺼져 있으며 하나 이상 선택해야 합니다. 공통 기능은 지원하는 운영체제를 모두 선택합니다.

버전 번호는 릴리스마다 기존 태그와 초안보다 큰 `X.Y.Z`를 하나 입력합니다. 선택한 운영체제에만 이 번호가 적용됩니다. 다음은 배포 순서의 예입니다.

| 선택한 대상 | Mac 최신 버전 | Windows 최신 버전 | Linux 최신 버전 |
| --- | --- | --- | --- |
| Mac, Windows | 0.1.1 | 0.1.1 | — |
| Windows | 0.1.1 | 0.1.2 | — |
| Linux | 0.1.1 | 0.1.2 | 0.1.3 |
| Mac, Windows, Linux | 0.1.4 | 0.1.4 | 0.1.4 |

**처음에는 Mac과 Windows를 함께 선택하는 것을 권장합니다.** 기존 `v0.1.0`은 공용 `latest.json`에서 버전 하나만 읽습니다. 두 운영체제를 함께 배포하면 이후 단독 배포 때도 공용 파일에 마지막 공통 버전을 유지합니다. 그 버전을 놓친 사용자도 먼저 공통 버전으로 업데이트한 다음 자기 운영체제의 최신 버전을 받을 수 있습니다.

첫 공통 배포 전에 한쪽만 배포할 수도 있습니다. 이때 공용 파일에는 해당 운영체제만 들어갑니다. 반대쪽 `v0.1.0` 앱은 자동 알림이 없고 수동 확인 시 오류가 표시될 수 있습니다. 이 상태에서 반대쪽을 단독 배포하면 앞선 업데이트를 놓친 `v0.1.0` 사용자는 다음 해당 운영체제 배포까지 기다리거나 정식 설치 파일로 업데이트해야 합니다. Linux만 배포할 때는 공용 파일을 유지합니다.

## 배포와 검증

1. 배포할 변경 사항만 검토해 `develop`에서 `main`으로 합칩니다. 워크플로에서 대상과 버전, 앱에 표시할 변경 사항을 입력합니다.
2. 선택한 운영체제의 테스트, 빌드, 서명이 끝나면 [Releases](https://github.com/boyekim/suechup/releases)에 초안이 생깁니다. 초안 본문을 편집해도 앱에 표시할 변경 사항은 바뀌지 않습니다.
3. 선택한 운영체제의 설치 파일을 실행하고 아래 표의 업데이트 파일과 버전, 태그, 서명을 확인합니다. 선택하지 않은 운영체제는 직전 정식 릴리스와 버전, 변경 사항, 서명, 원래 다운로드 URL이 같아야 합니다. 기존 설치 파일도 그대로 복사하므로 **Latest** 페이지에서 계속 받을 수 있습니다. Linux를 처음 배포하기 전에는 Linux 파일이 없습니다.
4. 초안을 만든 뒤 다른 정식 릴리스가 공개됐다면 새 기준으로 초안을 다시 준비합니다. 이전 태그와 파일은 여전히 다운로드에 쓰일 수 있으니 유지합니다.
5. **Set as a pre-release**를 끄고 **Set as the latest release**를 선택한 뒤 **Publish release**를 누릅니다. 대상 앱의 이전 버전에서 `업데이트 확인…`으로 설치와 재시작 후 메모 보존을 확인합니다. 대상에서 제외한 운영체제의 최신 앱에서는 새 버전이 표시되지 않아야 합니다.

| 운영체제 | 설치 파일 | 앱이 확인하는 파일 | 업데이트 패키지 |
| --- | --- | --- | --- |
| Mac (Apple Silicon · Intel) | `Suechup-Mac.dmg` | `latest-darwin.json` | `Suechup.app.tar.gz` |
| Windows (x64) | `Suechup-Windows-setup.exe` | `latest-windows.json` | 설치 파일과 동일 |
| Linux (x64) | `Suechup-Linux.AppImage` | `latest-linux.json` | 설치 파일과 동일 |

### Mac 설치 창 확인

GitHub Actions에서는 Tauri가 Finder 배치 설정을 생략하므로, 서명한 앱을 `dmgbuild`로 포장합니다. 창 크기와 아이콘 좌표는 `src-tauri/tauri.conf.json`의 `bundle.macOS.dmg`에서 읽습니다. 배경을 교체할 때는 `src-tauri/dmg/install.png`와 Retina용 `install@2x.png`를 함께 바꿔 주세요.

Mac에서 앱을 빌드한 뒤 Python 3.11 이상으로 배포용과 같은 설치 창을 확인할 수 있습니다.

```sh
python3 -m venv .dev/dmg
.dev/dmg/bin/python -m pip install --only-binary=:all: --require-hashes -r src-tauri/dmg/requirements.txt
.dev/dmg/bin/python src-tauri/dmg/build.py src-tauri/target/release/bundle/macos/Suechup.app work/Suechup-Mac.dmg
open work/Suechup-Mac.dmg
```

화살표가 왼쪽 쑤첩에서 오른쪽 Applications 폴더를 가리키고 아래 안내 문구가 온전히 보이는지 확인합니다. 기존 Finder 탭에서 열리면 창 크기는 해당 창의 설정을 따릅니다.

## 앱 동작

- 정식 빌드는 시작 약 10초 후와 실행 중 24시간마다 운영체제별 파일을 확인합니다. 일반 개발 실행과 기본 로컬 빌드는 자동 확인을 하지 않습니다. 업데이트 확인에 메모 내용은 전송되지 않습니다.
- **하루 뒤에**를 누르면 같은 버전 안내를 24시간 동안 숨깁니다. 메뉴의 `업데이트 확인…`으로 언제든 다시 확인할 수 있습니다.
- **지금 업데이트**를 누르면 다운로드 후 서명과 버전을 검증합니다. 숨겨진 창까지 세 포스트잇을 모두 저장한 뒤 설치하고 다시 시작합니다. 저장 확인이 15초를 넘기거나 실패하면 설치를 중단합니다.
- 최초 배포 전의 개발용 앱은 정식 설치 파일로 한 번 교체해야 합니다. 앱 식별자와 기존 데이터 폴더를 유지합니다.

## 서명과 점검

업데이트 전용 공개 키는 `src-tauri/tauri.conf.json`에 있습니다. 비밀 키는 GitHub Actions의 `release` 환경에 `TAURI_SIGNING_PRIVATE_KEY`로 등록합니다. 이 환경의 허용 브랜치는 `main` 하나로 제한합니다. 비밀 키는 저장소 밖에 백업하고 로그나 커밋에 남기지 않습니다. 이미 배포한 앱이 검증할 수 있도록 같은 키를 유지합니다.

Mac은 Apple Silicon과 Intel을 지원하는 유니버설 앱으로 빌드하고 임시 서명(ad hoc)을 적용합니다. Apple Developer ID 서명과 공증, Windows 게시자 인증서 서명은 별도 단계입니다. 첫 설치 시 운영체제가 경고하거나 실행을 차단할 수 있습니다. Linux는 AppImage에 실행 권한을 주고 실행합니다.

로컬에서 `npm test`, `npm run build`, `npm run desktop:test -- --locked --features release-updater`로 검사합니다. 푸시와 테스트에는 배포용 비밀 키가 필요하지 않습니다.
