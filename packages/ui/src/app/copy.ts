import type { CopyOf } from '../lib/i18n/define';

/** Boot, sign-in and the app shell. */
export const ko = {
  'app.bootError': '앱 불러오기 실패',
  'app.nav.label': '메뉴',
  'app.workspace.domains': '도메인 {n}개',
  'app.signOut': '로그아웃',
  'app.signOutFailed': '로그아웃 실패',
  'app.alerts.label': '경고',
  'app.alerts.more': '경고 {n}건 더',
  'app.signIn.title': '로그인',
  'app.signIn.password': '비밀번호',
  'app.signIn.submit': '로그인',
  'app.signIn.wrong': '비밀번호 불일치',
  'app.signIn.limited': '시도 횟수 초과 · 10분 후 다시 시도',
  'app.signIn.unset': '로그인 비밀번호 미설정 · 서버 ACCESS_PASSWORD 필요',
  'app.signIn.network': '서버 연결 실패',
} as const;

export const en: CopyOf<typeof ko> = {
  'app.bootError': "Couldn't start the app",
  'app.nav.label': 'Main menu',
  'app.workspace.domains': '{n} domains',
  'app.signOut': 'Sign out',
  'app.signOutFailed': "Couldn't sign out",
  'app.alerts.label': 'Alerts',
  'app.alerts.more': '{n} more {n|alert|alerts}',
  'app.signIn.title': 'Sign in',
  'app.signIn.password': 'Password',
  'app.signIn.submit': 'Sign in',
  'app.signIn.wrong': 'Wrong password',
  'app.signIn.limited': 'Too many attempts. Try again in 10 minutes.',
  'app.signIn.unset': 'No sign-in password. Set ACCESS_PASSWORD on the server.',
  'app.signIn.network': "Couldn't reach the server",
};
