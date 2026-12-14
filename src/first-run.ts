import { todayText } from './editor/document';
import type { PaneId } from './types';

interface GuideOptions {
  desktop: boolean;
  mac: boolean;
  date?: Date;
}

export function firstRunNote(pane: PaneId, { desktop, mac, date }: GuideOptions): string {
  switch (pane) {
    case 'inbox':
      return [
        '일단 생각나는 건 여기에 적어두세요.',
        '정리는 나중에 해도 괜찮아요!',
        '오른쪽 ↗를 누르면 TODO로 옮겨져요.',
        '',
        '저녁에 산책하기',
      ].join('\n');
    case 'todo':
      return [
        todayText(date),
        '',
        '- [x] 쑤첩 설치하기',
        '- [ ] 체크박스를 눌러 완료해 보기',
        '- [ ] Enter를 눌러 할 일 추가하기',
        '',
        '**체크박스 만드는 법**',
        '· 상단 체크리스트 아이콘 누르기',
        '· 줄 앞에 `[]` 입력하기',
        '',
        '↙를 누르면 INBOX에 복사돼요.',
      ].join('\n');
    case 'notes': {
      const modifier = mac ? '⌘' : 'Ctrl';
      return [
        '**쑤첩에 오신 걸 환영해요!**',
        '',
        '기억하고 싶은 것들을 자유롭게 적어보세요.',
        '',
        `· ${modifier} + B로 **굵게 쓰기**`,
        `· ${modifier} + I로 *기울여 쓰기*`,
        ...(desktop ? ['· 핀을 누르면 항상 위에 고정돼요.'] : []),
        '· 작성한 내용은 자동으로 저장돼요.',
        '',
        '이 안내 메모는 편하게 지우셔도 돼요 :)',
      ].join('\n');
    }
  }
}
