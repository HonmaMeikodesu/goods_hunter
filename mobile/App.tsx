import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator, Alert, AppState, BackHandler, FlatList, Image, Linking, NativeModules, PermissionsAndroid, Platform,
  RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextInputProps,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { setBackgroundColorAsync } from 'expo-system-ui';
import {
  cornflowerColors, cornflowerCorner as corner, cornflowerSpace as space,
  cornflowerType as typography, type CornflowerColors,
} from './design/menma/native';
import { CornflowerProvider, useCornflower } from './design/menma/react-native';
import { Action, ThemePressable } from './action';
import {
  ExpiredSession, login, readSession, request, savePhoneSearchReceipt, saveSession, sites, waitForDiscoveries,
  type ActiveState, type CollectorBackend, type CollectorState, type PriceTrack, type Product, type Session, type Site, type SiteStatus, type SiteTasks,
} from './api';
import { DashboardTabs, PanelLink, SearchButton, SettingsToggle, type DashboardTab } from './dashboard-ui';
import {
  phoneSearchGroups, taskAdultLabel, type PhoneSearchBrowser, type PhoneSearchChoice, type PhoneSearchGroup, type PhoneSearchSync,
} from './phone-search-batch';
import { PhoneSearchDialog } from './phone-search-dialog';
import { phoneSearchReceipt, type PhoneSearchReceipt } from './phone-search-receipt';
import { RemoteBrowser } from './remote-browser';
import { createSessionUpdater } from './software-update';
import { SwipeDelete } from './swipe-delete';
import { UpdatePanel } from './update-panel';

const watcher = require('./assets/menma/watch.png');
const waiting = require('./assets/menma/waiting.png');
const nativePhoneSearch = Platform.OS === 'android' ? NativeModules.GoodsHunterPhoneSearch : undefined;
const phoneSearch: PhoneSearchBrowser | undefined =
  typeof nativePhoneSearch?.check === 'function' && typeof nativePhoneSearch.prepare === 'function' &&
  typeof nativePhoneSearch.runBatch === 'function' ? nativePhoneSearch : undefined;
const phoneAgent: {
  schedule(server: string, token: string, enabled: boolean): Promise<void>;
  openListing(url: string): Promise<boolean>;
  proxySettings(command: string, value: string): Promise<string>;
} | undefined = typeof nativePhoneSearch?.schedule === 'function' ? nativePhoneSearch : undefined;
const collectorLabels = { 'self-hosted': '服务端容器', phone: '手机' } as const;
const androidNotifications: {
  start(server: string, token: string): Promise<void>;
  resume(server: string, token: string): Promise<boolean>;
  stop(): Promise<void>;
} | undefined = Platform.OS === 'android' ? NativeModules.GoodsHunterDiscoveryNotifications : undefined;
const taskRoute = phoneSearch ? 'tasks?' + Object.keys(sites).map(site => 'phoneSearch=' + site).join('&') : 'tasks';
const tabTitles: Record<DashboardTab, string> = { discoveries: '谷子猎手', search: '搜索', tracking: '商品追踪', settings: '设置' };
const detailTitles = { receipt: '同步回执', 'add-tracking': '添加追踪', connection: '连接设置', collector: '定时采集', proxy: '手机代理', updates: '应用更新' } as const;
type DashboardDetail = { page: 'receipt' | 'connection' | 'updates' | 'collector' | 'proxy' } |
  { page: 'add-tracking'; initialLink: string; from: DashboardTab };
type SearchDiagnostic = { site: Site; keyword: string; text: string };

export default function App() {
  return <CornflowerProvider><AppContent /></CornflowerProvider>;
}

function AppContent() {
  const { colors, mode } = useCornflower();
  const styles = useStyles();
  const [session, setSession] = useState<Session | null | undefined>();
  const [loginError, setLoginError] = useState('');
  useEffect(() => {
    readSession().catch(() => null).then(result => {
      if (!result) void phoneAgent?.schedule('', '', false).catch(() => {});
      if (!result) void androidNotifications?.stop().catch(() => {});
      setSession(result);
    });
  }, []);
  useEffect(() => {
    if (Platform.OS === 'android') void setBackgroundColorAsync(colors.surface).catch(() => {});
  }, [colors.surface]);

  async function changeSession(next: Session | null, message = '') {
    if (next) await saveSession(next);
    else {
      if (session && !message) void request(session, 'logout', {}).catch(() => {});
      await phoneAgent?.schedule('', '', false).catch(() => {});
      await androidNotifications?.stop().catch(() => {});
      await saveSession(null).catch(() => {});
    }
    setLoginError(message);
    setSession(next);
  }

  return <SafeAreaProvider>
    <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
    <SafeAreaView style={styles.root}>
      {session === undefined ? <ActivityIndicator color={colors.primary} style={styles.loading} /> :
        session ? <Dashboard session={session} onExit={message => void changeSession(null, message)} /> :
          <SignIn onLogin={changeSession} initialError={loginError} />}
    </SafeAreaView>
  </SafeAreaProvider>;
}

function SignIn({ onLogin, initialError }: { onLogin: (session: Session) => Promise<void>; initialError: string }) {
  const styles = useStyles();
  const [server, setServer] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy || !server.trim() || !email.trim() || !password || !code.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onLogin(await login(server, email.trim(), password, code.trim()));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <FlatList data={[]} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}
    ListHeaderComponent={<View style={styles.login}>
      <View style={styles.brand}><Image source={watcher} style={styles.menma} /><Text style={styles.title}>谷子猎手</Text></View>
      <Text style={styles.label}>服务地址</Text>
      <FormInput value={server} onChangeText={setServer} autoCapitalize="none"
        autoCorrect={false} keyboardType="url" placeholder="https://" accessibilityLabel="服务地址" />
      <Text style={styles.label}>邮箱</Text>
      <FormInput value={email} onChangeText={setEmail} autoCapitalize="none"
        autoCorrect={false} autoComplete="email" keyboardType="email-address" accessibilityLabel="邮箱" />
      <Text style={styles.label}>密码</Text>
      <FormInput value={password} onChangeText={setPassword} secureTextEntry
        autoComplete="current-password" accessibilityLabel="密码" />
      <Text style={styles.label}>连接码</Text>
      <FormInput value={code} onChangeText={setCode} secureTextEntry autoCapitalize="none"
        autoCorrect={false} autoComplete="off" onSubmitEditing={() => void submit()} accessibilityLabel="连接码" />
      <Action label={busy ? '登录中…' : '登录'} primary disabled={busy || !server || !email || !password || !code} onPress={() => void submit()} />
      {error ? <Text selectable accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </View>} renderItem={() => null} />;
}

function FormInput({ onFocus, onBlur, style, ...props }: TextInputProps) {
  const { colors, mode } = useCornflower();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  return <TextInput {...props} style={[styles.input, focused && styles.inputFocused, style]}
    placeholderTextColor={colors.onSurfaceVariant} selectionColor={colors.primaryContainer}
    cursorColor={colors.primary} keyboardAppearance={mode}
    onFocus={event => { setFocused(true); onFocus?.(event); }}
    onBlur={event => { setFocused(false); onBlur?.(event); }} />;
}

function Dashboard({ session, onExit }: { session: Session; onExit: (message?: string) => void }) {
  const { colors } = useCornflower();
  const styles = useStyles();
  const updater = useMemo(() => createSessionUpdater(session), [session]);
  const update = useSyncExternalStore(updater.subscribe, updater.read, updater.read);
  const [state, setState] = useState<ActiveState | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [productWithActions, setProductWithActions] = useState<string | null>(null);
  const [taskGroups, setTaskGroups] = useState<SiteTasks[] | null>(null);
  const [tasksError, setTasksError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [searchDiagnostic, setSearchDiagnostic] = useState<SearchDiagnostic>();
  const [phoneSelection, setPhoneSelection] = useState<PhoneSearchGroup[] | null>(null);
  const [repairSite, setRepairSite] = useState<Site | null>(null);
  const [remoteBrowserTicket, setRemoteBrowserTicket] = useState<string | null>(null);
  const [receipt, setReceipt] = useState(session.phoneSearchReceipt);
  const [receiptSaveFailed, setReceiptSaveFailed] = useState(false);
  const [working, setWorking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<DashboardTab>('discoveries');
  const [detail, setDetail] = useState<DashboardDetail | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const refreshID = useRef(0);
  const tasksRequestID = useRef(0);
  const busy = useRef(false);
  const exit = useRef(onExit);
  exit.current = onExit;
  const running = state?.sites.some(site => site.running) ?? false;
  const updateAvailable = update.apk !== null || update.status === 'ready';
  const phoneGroups = useMemo(() => phoneSearchGroups(taskGroups ?? []), [taskGroups]);

  const selectTab = useCallback((next: DashboardTab) => {
    setDetail(null);
    setProductWithActions(null);
    setTab(next);
  }, []);

  const goBack = useCallback(() => {
    if (detail?.page === 'add-tracking') selectTab(detail.from);
    else if (detail) setDetail(null);
    else if (tab !== 'discoveries') selectTab('discoveries');
    else return false;
    return true;
  }, [detail, selectTab, tab]);

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', goBack);
    return () => listener.remove();
  }, [goBack]);

  useEffect(() => {
    let active = true;
    function handle(url: string | null | undefined) {
      if (!active || !url) return;
      if (url === 'goods-hunter://discoveries') selectTab('discoveries');
      const site = (Object.keys(sites) as Site[]).find(key => url === 'goods-hunter://collector/' + key.toLowerCase());
      if (site) {
        selectTab('settings');
        setRepairSite(site);
      }
    }
    const listener = Linking.addEventListener('url', event => handle(event.url));
    void Linking.getInitialURL().then(handle).catch(() => {});
    return () => { active = false; listener.remove(); };
  }, [selectTab]);

  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [tab, detail]);

  const showError = useCallback((cause: unknown) => {
    if (cause instanceof ExpiredSession) exit.current(cause.message);
    else setError((cause as Error).message);
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const id = ++refreshID.current;
    try {
      const [next, items] = await Promise.all([
        request<ActiveState>(session, 'state'), request<Product[]>(session, 'products'),
      ]);
      if (signal?.aborted || refreshID.current !== id) return false;
      setState(next);
      if (next.collector && AppState.currentState === 'active') {
        await phoneAgent?.schedule(session.server, session.token, next.collector.backend === 'phone');
      }
      if (signal?.aborted || refreshID.current !== id) return false;
      setProducts(items);
      setError('');
      return true;
    } catch (cause) {
      if (!signal?.aborted && refreshID.current === id) showError(cause);
      return false;
    }
  }, [session, showError]);

  const refreshTasks = useCallback(async () => {
    const id = ++tasksRequestID.current;
    try {
      const groups = await request<SiteTasks[]>(session, taskRoute);
      if (tasksRequestID.current !== id) return;
      setTaskGroups(groups);
      setTasksError('');
    } catch (cause) {
      if (tasksRequestID.current !== id) return;
      if (cause instanceof ExpiredSession) showError(cause);
      else setTasksError('暂时无法读取定时任务，下拉可刷新。');
    }
  }, [session, showError]);

  useEffect(() => {
    let foreground: AbortController | undefined;

    async function followDiscoveries(signal: AbortSignal) {
      let cursor: string | undefined;
      while (!signal.aborted) {
        try {
          const next = await waitForDiscoveries(session, cursor, signal);
          if (signal.aborted) return;
          if (next === cursor) continue;
          if (await refresh(signal)) {
            cursor = next;
            continue;
          }
        } catch (cause) {
          if (signal.aborted) return;
          if (cause instanceof ExpiredSession) {
            showError(cause);
            return;
          }
        }
        if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 5_000));
      }
    }

    function syncForeground(status: string) {
      if (status !== 'active') {
        foreground?.abort();
        foreground = undefined;
        return;
      }
      if (foreground) return;
      foreground = new AbortController();
      const { signal } = foreground;
      void refresh(signal);
      void refreshTasks();
      void updater.check();
      void followDiscoveries(signal);
      void androidNotifications?.resume(session.server, session.token).then(enabled => {
        if (!signal.aborted) setNotificationsEnabled(enabled);
      }).catch(() => {});
    }

    const listener = AppState.addEventListener('change', syncForeground);
    syncForeground(AppState.currentState ?? 'active');
    return () => {
      foreground?.abort();
      listener.remove();
      refreshID.current++;
      tasksRequestID.current++;
      void updater.cancelApk();
    };
  }, [refresh, refreshTasks, session, showError, updater]);

  async function switchCollector(backend: CollectorBackend) {
    if (switching || !state?.collector) return;
    setSwitching(true);
    setError('');
    try {
      const collector = await request<CollectorState>(session, 'collector', { backend });
      refreshID.current++;
      setState(current => current && { ...current, collector });
      await phoneAgent?.schedule(session.server, session.token, backend === 'phone');
    } catch (cause) {
      showError(cause);
    } finally {
      setSwitching(false);
    }
  }

  useEffect(() => {
    if (tab !== 'settings' || state?.collector?.backend !== 'phone' || detail?.page === 'proxy') return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active' && !switching) void refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [state?.collector?.backend, tab, detail, switching, refresh]);

  async function toggleNotifications() {
    if (!androidNotifications || notificationBusy) return;
    setNotificationBusy(true);
    setError('');
    try {
      if (notificationsEnabled) {
        await androidNotifications.stop();
      } else {
        if (Number(Platform.Version) >= 33) {
          const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
          if (granted !== PermissionsAndroid.RESULTS.GRANTED) throw new Error('请在系统设置中允许谷子猎手发送通知。');
        }
        await androidNotifications.start(session.server, session.token);
      }
      setNotificationsEnabled(!notificationsEnabled);
    } catch (cause) {
      showError(cause);
    } finally {
      setNotificationBusy(false);
    }
  }

  useEffect(() => {
    if (!running) return;
    // Keep the previous request alive on slow connections.
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    const tick = async () => {
      if (!busy.current) await refresh();
      if (!finished) timer = setTimeout(tick, 2500);
    };
    timer = setTimeout(tick, 2500);
    return () => { finished = true; clearTimeout(timer); };
  }, [refresh, running]);

  async function act(...[route, body]: ['viewed', { ids: string[] }] | ['scan', { site?: Site }]) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setNotice('');
    setError('');
    refreshID.current++;
    try {
      if (route === 'viewed') {
        await request(session, route, body);
        const viewed = new Set(body.ids);
        setProducts(current => current.filter(item => !viewed.has(item.id)));
        setProductWithActions(current => current && viewed.has(current) ? null : current);
      } else {
        const next = await request<ActiveState>(session, route, body);
        setState(next);
        if (route === 'scan' && next.sites.length === 0) setNotice('当前没有搜索订阅。');
      }
      if (route === 'scan' && !('site' in body)) await Promise.all([refresh(), refreshTasks()]);
      else await refresh();
    } catch (cause) {
      showError(cause);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function openPhoneSearch() {
    if (busy.current || !phoneSearch || !phoneGroups.length) return;
    busy.current = true;
    setWorking(true);
    setNotice('');
    setError('');
    setPhoneSelection(phoneGroups);
  }

  function closePhoneSearch() {
    setPhoneSelection(null);
    busy.current = false;
    setWorking(false);
  }

  useEffect(() => {
    if (!repairSite || !state || working) return;
    setRepairSite(null);
    if (state.collector?.backend !== 'self-hosted') return;
    if (state.remoteBrowser && state.profileCollector) void openRemoteBrowser(repairSite);
    else {
      setDetail({ page: 'collector' });
      Alert.alert(sites[repairSite] + ' · 容器采集受阻',
        '此账号尚未接入可续登的采集浏览器。请在采集机处理，或在定时采集中切换到手机。');
    }
  }, [repairSite, state, working]);

  async function openRemoteBrowser(repair?: Site) {
    if (busy.current || !state?.remoteBrowser) return;
    busy.current = true;
    setWorking(true);
    setError('');
    try {
      const { ticket } = await request<{ ticket?: unknown }>(session, repair ? 'remote-browser?repair=' + repair : 'remote-browser', {});
      if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
        throw new Error('服务端未返回有效的远程操作凭证。');
      }
      setRemoteBrowserTicket(ticket);
    } catch (cause) {
      showError(cause);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function closeRemoteBrowser() {
    if (remoteBrowserTicket) {
      void request(session, 'remote-browser/close', { ticket: remoteBrowserTicket }).catch(() => {});
    }
    setRemoteBrowserTicket(null);
  }

  async function searchOnPhone(tasks: PhoneSearchChoice[]): Promise<PhoneSearchSync[] | null> {
    if (!phoneSearch) return null;
    const pages = tasks.map(({ id, site, url, requiresYahooLogin }) => ({ id, site, url, requiresYahooLogin }));
    const outcomes = await phoneSearch.runBatch(pages, session.server, session.token);
    if (!outcomes) return null;
    if (outcomes.length > tasks.length) throw new Error('手机搜索返回的任务数异常。');
    const synced: PhoneSearchSync[] = [];
    let latest: PhoneSearchReceipt | undefined;
    let diagnostic: SearchDiagnostic | undefined;
    for (const [index, result] of outcomes.entries()) {
      const { site, keyword } = tasks[index];
      if (result.diagnosticReport) {
        const upload = result.status === 'done' ? '服务端已确认' : '未取得成功回执';
        diagnostic = { site, keyword, text: `${result.diagnosticReport}\n上传　${upload}` };
      }
      if (result.status === 'expired') {
        showError(new ExpiredSession('登录已过期，请重新登录。'));
        return null;
      }
      if (result.status === 'done') {
        latest = phoneSearchReceipt(site, result.extracted, { data: result }, undefined, new Date(result.receivedAt));
        synced.push({ status: 'done', receipt: latest });
      } else if (result.status === 'failed') {
        synced.push({ status: 'failed', detail: result.detail });
      } else {
        synced.push({ status: result.status });
      }
    }
    if (diagnostic) setSearchDiagnostic(diagnostic);
    if (latest) {
      setReceipt(latest);
      setReceiptSaveFailed(false);
      try {
        await savePhoneSearchReceipt(session, latest);
      } catch {
        setReceiptSaveFailed(true);
      }
      void refresh();
      void refreshTasks();
    }
    return synced;
  }

  const siteRows = (Object.keys(sites) as Site[]).flatMap(site => {
    const group = taskGroups?.find(row => row.site === site);
    const status = state?.sites.find(row => row.site === site);
    return group || status ? [{ site, group, status }] : [];
  });

  function addTracking(link: string) {
    setDetail({ page: 'add-tracking', initialLink: link, from: tab });
    setTab('tracking');
  }

  async function refreshPage() {
    setRefreshing(true);
    try {
      await Promise.all([refresh(), refreshTasks()]);
    } finally {
      setRefreshing(false);
    }
  }

  let secondaryPage: ReactNode;
  if (tab === 'search') {
    secondaryPage = detail?.page === 'receipt' ?
      <SyncReceipt receipt={receipt} saveFailed={receiptSaveFailed} diagnostic={searchDiagnostic} /> : <>
        <View style={styles.searchActions}>
          <SearchButton device="search" label={running ? '正在搜索…' : '搜索最新商品'} disabled={working || running}
            onPress={() => void act('scan', {})} />
          {phoneSearch ? <SearchButton device="phone" label="用手机搜索" disabled={working || phoneGroups.length === 0}
            onPress={openPhoneSearch} /> : null}
        </View>
        {notice ? <Text accessibilityLiveRegion="polite" style={styles.subtle}>{notice}</Text> : null}
        {receipt || searchDiagnostic ? <View style={styles.panel}>
          <PanelLink label="同步回执" summary={receipt ? `${sites[receipt.site]} · ${formatDate(receipt.receivedAt)}` : '查看最近一次运行详情'}
            onPress={() => setDetail({ page: 'receipt' })} />
        </View> : null}
        <View style={styles.sectionStack}>
          <Text accessibilityRole="header" style={styles.heading}>搜索任务</Text>
          {siteRows.length ? <View style={styles.sectionStack}>
            {siteRows.map(row => <SiteRow key={row.site} {...row} tasksLoading={!taskGroups && !tasksError}
              canRetry={!working} onRetry={site => void act('scan', { site })} onError={showError} />)}
          </View> : taskGroups ? <Text style={styles.subtle}>暂无搜索任务。</Text> : null}
          {tasksError ? <Text accessibilityRole="alert" style={styles.error}>{tasksError}</Text> :
            !taskGroups ? <ActivityIndicator color={colors.primary} /> : null}
        </View>
      </>;
  } else if (tab === 'tracking') {
    secondaryPage = <PriceTrackingPanel session={session} initialLink={detail?.page === 'add-tracking' ? detail.initialLink : undefined}
      onAdded={() => setDetail(current => current === detail ? null : current)} onError={showError} />;
  } else if (tab === 'settings') {
    if (detail?.page === 'updates') secondaryPage = <UpdatePanel updater={updater} />;
    else if (detail?.page === 'proxy') secondaryPage = <ProxyPanel />;
    else if (detail?.page === 'collector') secondaryPage = <View style={styles.sectionStack}>
      <Text style={styles.subtle}>本账号的所有定时搜索和单品追踪从下一次执行起使用所选采集端。</Text>
      {state?.collector ? <View accessibilityRole="radiogroup" style={styles.panel}>
        {(Object.keys(collectorLabels) as CollectorBackend[]).map(backend =>
          <Choice key={backend} label={collectorLabels[backend]} selected={state.collector?.backend === backend}
            disabled={switching || (backend === 'phone' && !phoneAgent)}
            onPress={() => void switchCollector(backend)} />)}
      </View> : <Text style={styles.warning}>请先更新谷子猎手服务端。</Text>}
      {switching ? <ActivityIndicator color={colors.primary} /> : null}
      {state?.collector?.backend === 'phone' ? <Text accessibilityLiveRegion="polite"
        style={state.collector.phoneOnline ? styles.success : styles.warning}>
        {state.collector.phoneOnline ? '手机在线，正在接收任务' : '手机尚未连接，离线期间跳过当次任务'}
      </Text> : null}
      <Text style={styles.subtle}>手机仅提取搜索结果的第一页。后台服务被系统停止后，重新打开 App 即可恢复。离线任务不补跑。</Text>
      {phoneAgent ? <View style={styles.panel}><PanelLink label="手机代理" summary="配置海外站点的订阅和节点"
        onPress={() => setDetail({ page: 'proxy' })} /></View> : null}
    </View>;
    else if (detail?.page === 'connection') secondaryPage = <View style={styles.paddedPanel}>
      <Text style={styles.siteName}>{state ? '已验证连接' : '服务地址'}</Text>
      <Text selectable style={styles.subtle}>{session.server}</Text>
      <View style={styles.inlineActions}><Action label="退出登录" onPress={() => onExit()} /></View>
    </View>;
    else secondaryPage = <>
      <View style={styles.sectionStack}>
        <Text accessibilityRole="header" style={styles.heading}>采集</Text>
        <View style={styles.panel}>
          <PanelLink label="定时采集" summary={state?.collector ? collectorLabels[state.collector.backend] +
            (state.collector.backend === 'phone' ? (state.collector.phoneOnline ? ' · 在线' : ' · 未连接') : '') : '选择采集端'}
            onPress={() => setDetail({ page: 'collector' })} />
          {phoneAgent ? <><View style={styles.divider} /><PanelLink label="手机代理" summary="订阅与节点"
            onPress={() => setDetail({ page: 'proxy' })} /></> : null}
        </View>
      </View>
      {androidNotifications ? <View style={styles.sectionStack}>
        <Text accessibilityRole="header" style={styles.heading}>通知</Text>
        <View style={styles.panel}>
          <View style={styles.settingRow}>
            <View style={styles.grow}>
              <Text style={styles.siteName}>系统通知</Text>
              <Text style={styles.subtle}>接收商品动态、采集验证和重新登录提醒。</Text>
            </View>
            <SettingsToggle label="系统通知" value={notificationsEnabled}
              onValueChange={() => void toggleNotifications()} disabled={notificationBusy} />
          </View>
        </View>
      </View> : null}
      <View style={styles.sectionStack}>
        <Text accessibilityRole="header" style={styles.heading}>应用与连接</Text>
        <View style={styles.panel}>
          <PanelLink label="连接设置" summary={state ? '已验证连接' : session.server} onPress={() => setDetail({ page: 'connection' })} />
          {Platform.OS === 'android' && state?.remoteBrowser ? <>
            <View style={styles.divider} />
            <PanelLink label="容器浏览器" summary="在容器内登录或完成人工验证"
              disabled={working} onPress={() => void openRemoteBrowser()} />
          </> : null}
          <View style={styles.divider} />
          <PanelLink label="应用更新" summary={updateAvailable ? '有可用更新' : update.version} onPress={() => setDetail({ page: 'updates' })} />
        </View>
      </View>
    </>;
  }

  const feedback = error ? <View>
    <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
    {!state ? <Action label="重新连接" onPress={() => void refreshPage()} /> : null}
  </View> : !state && tab === 'discoveries' ? <ActivityIndicator color={colors.primary} /> : null;
  const refreshControl = <RefreshControl refreshing={refreshing} onRefresh={refreshPage} tintColor={colors.primary}
    colors={[colors.primary]} progressBackgroundColor={colors.surfaceContainerHigh} />;

  return <>
    <View style={styles.screenHeader}>
      {detail ? <ThemePressable accessibilityRole="button" accessibilityLabel="返回" ink={colors.primary}
        onPress={goBack} style={styles.back}>
        <Text aria-hidden style={styles.backArrow}>‹</Text>
      </ThemePressable> : null}
      {tab === 'discoveries' ? <Image source={watcher} style={styles.headerAvatar} /> : null}
      <Text accessibilityRole="header" style={[styles.title, styles.grow]}>{detail ? detailTitles[detail.page] : tabTitles[tab]}</Text>
      {tab === 'tracking' && !detail ? <Action label="添加追踪" tonal onPress={() => addTracking('')} /> : null}
    </View>
    {tab === 'discoveries' ? <FlatList data={products} keyExtractor={item => item.id}
      keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}
      refreshControl={refreshControl} onScrollBeginDrag={() => setProductWithActions(null)}
      ListHeaderComponent={<>
        <View style={styles.discoveryHeader}>
          <View style={styles.discoveryTitle}>
            <Text accessibilityRole="header" style={styles.heading}>最新发现</Text>
            {products.length ? <Text accessibilityLabel={`${products.length} 件未看商品`} style={styles.countPill}>
              {products.length}
            </Text> : null}
          </View>
          {products.length ? <Action label="全部标为已看" disabled={working}
            onPress={() => void act('viewed', { ids: products.map(item => item.id) })} /> : null}
        </View>
        {feedback}
      </>}
      renderItem={({ item }) => <ProductRow item={item} onError={showError} onTrack={addTracking}
        actionsOpen={productWithActions === item.id} canDelete={!working}
        onActionsChange={open => setProductWithActions(current => open ? item.id : current === item.id ? null : current)}
        onDelete={() => void act('viewed', { ids: [item.id] })} />}
      ListEmptyComponent={state ? <View style={styles.empty}><Image source={waiting} style={styles.menma} />
        <Text style={styles.subtle}>{running ? '搜索结果会陆续出现在这里。' : '暂时没有未看的商品动态。'}</Text></View> : undefined}
    /> : <ScrollView ref={scroll} style={styles.loading} keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.page, styles.screenStack]}
      refreshControl={tab === 'search' && !detail ? refreshControl : undefined}>
      {feedback}
      {secondaryPage}
    </ScrollView>}
    {!detail ? <DashboardTabs current={tab} onChange={selectTab} /> : null}
    {phoneSearch && phoneSelection ? <PhoneSearchDialog groups={phoneSelection}
      browser={phoneSearch} onSearch={searchOnPhone} onClose={closePhoneSearch} /> : null}
    {remoteBrowserTicket ? <RemoteBrowser key={remoteBrowserTicket} server={session.server} ticket={remoteBrowserTicket}
      onClose={closeRemoteBrowser} /> : null}
  </>;
}

function Choice({ label, selected, disabled, onPress }: {
  label: string; selected: boolean; disabled: boolean; onPress: () => void;
}) {
  const { colors } = useCornflower();
  const styles = useStyles();
  const ink = selected ? colors.onPrimaryContainer : colors.onSurface;
  return <ThemePressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: selected, disabled }}
    disabled={disabled} onPress={onPress} ink={ink}
    style={[styles.settingRow, selected && { backgroundColor: colors.primaryContainer }]}>
    <Text style={[styles.siteName, styles.grow, { color: ink }]}>{label}</Text>
    <Text aria-hidden style={[typography.titleLarge, { color: ink }]}>{selected ? '◉' : '○'}</Text>
  </ThemePressable>;
}

type ProxySettings = { enabled: boolean; nodes: string[]; selected: number; delay?: number };

function ProxyPanel() {
  const { colors } = useCornflower();
  const styles = useStyles();
  const [config, setConfig] = useState<ProxySettings>();
  const [url, setURL] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const edit = useCallback(async (command: string, argument = '') => {
    if (!phoneAgent) return;
    setError('');
    setBusy(true);
    try {
      const result: ProxySettings = JSON.parse(await phoneAgent.proxySettings(command, argument));
      setConfig(result);
      if (command === 'import') setURL('');
      if (command !== 'read') setExpanded(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void edit('read'); }, [edit]);
  const selected = config?.nodes[config.selected];
  return <>
    <View style={styles.panel}>
      <View style={styles.settingRow}>
        <View style={styles.grow}>
          <Text style={styles.siteName}>启用手机代理</Text>
          <Text style={styles.subtle}>商品链接始终在应用内打开。开启代理后，海外搜索、登录、商品图片、详情和追踪均走代理。闲鱼和谷子猎手服务直连。</Text>
        </View>
        <SettingsToggle label="启用手机代理" value={!!config?.enabled} disabled={busy || !selected}
          onValueChange={value => void edit('enable', String(value))} />
      </View>
      {selected ? <><View style={styles.divider} />
        <PanelLink label="当前节点" summary={selected} disabled={busy} onPress={() => setExpanded(!expanded)} />
      </> : null}
    </View>
    {busy ? <ActivityIndicator color={colors.primary} /> : null}
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {expanded && config ? <View style={styles.panel} accessibilityRole="radiogroup">
      {config.nodes.map((label, index) => <Choice key={index} label={label} selected={config.selected === index}
        disabled={busy} onPress={() => void edit('select', String(index))} />)}
    </View> : null}
    {selected && config ? <View style={styles.sectionStack}>
      <Text style={styles.subtle}>已导入 {config.nodes.length} 个节点。点「当前节点」可切换。</Text>
      {config.delay !== undefined ? <Text style={styles.success}>Mercari 连接成功 · {config.delay} ms</Text> : null}
      <View style={styles.trackActions}>
        <Action label="更新订阅" disabled={busy} onPress={() => void edit('refresh')} />
        <Action label="测试连接" tonal disabled={busy || !config.enabled} onPress={() => void edit('test')} />
      </View>
    </View> : null}
    <View style={styles.paddedPanel}>
      <Text style={styles.siteName}>{selected ? '替换订阅' : '导入订阅'}</Text>
      <Text style={styles.subtle}>目前仅支持 v2rayN 格式的订阅链接，不支持 Clash 或 Shadowsocks 格式。</Text>
      <Text style={styles.subtle}>链接和节点凭据仅加密保存在本机。导入后请选择节点并开启代理。</Text>
      <FormInput value={url} onChangeText={setURL} autoCorrect={false} autoCapitalize="none" autoComplete="off"
        secureTextEntry accessibilityLabel="HTTPS 订阅链接" placeholder="粘贴 HTTPS 订阅链接" maxLength={4096} />
      <View style={styles.trackActions}>
        {selected || error ? <Action label="移除订阅" disabled={busy} onPress={() => Alert.alert('移除订阅？',
          '将关闭代理并删除本机保存的链接和节点。', [{ text: '取消' }, { text: '移除', style: 'destructive', onPress: () => void edit('delete') }])} /> : null}
        <Action label="导入" primary disabled={busy || !url.trim()} onPress={() => void edit('import', url)} />
      </View>
    </View>
  </>;
}

function formatDate(value: string) {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function SyncReceipt({ receipt, saveFailed, diagnostic }: {
  receipt?: PhoneSearchReceipt; saveFailed: boolean; diagnostic?: SearchDiagnostic;
}) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  return <>
    {receipt ? <View style={styles.paddedPanel}>
      <Text style={styles.success}>同步成功</Text>
      <Text style={styles.heading}>{sites[receipt.site]}</Text>
      <Text style={styles.subtle}>{formatDate(receipt.receivedAt)}</Text>
      <View style={styles.receiptMetrics}>
        <View style={styles.metric}><Text style={styles.siteCount}>本页提取</Text>
          <Text style={styles.heading}>{receipt.extracted} 件</Text></View>
        <View style={styles.metric}><Text style={styles.siteCount}>服务端接受</Text>
          <Text style={styles.heading}>{receipt.found === null ? '未知' : `${receipt.found} 件`}</Text></View>
      </View>
      {receipt.skipped ? <Text style={styles.subtle}>另有 {receipt.skipped} 件商品信息不完整，已跳过。</Text> : null}
      {saveFailed ? <Text style={styles.warning}>这次回执暂时只能在当前会话查看。</Text> : null}
    </View> : <Text style={styles.subtle}>还没有成功的同步回执。</Text>}
    {receipt?.requestId || diagnostic ? <View style={styles.panel}>
      <ThemePressable accessibilityRole="button" aria-expanded={expanded} onPress={() => setExpanded(value => !value)}
        style={styles.settingRow}>
        <Text style={[styles.siteName, styles.grow]}>运行诊断</Text>
        <Text aria-hidden style={styles.actionText}>{expanded ? '收起' : '展开'}</Text>
      </ThemePressable>
      {expanded ? <View style={[styles.diagnostic, styles.divider]}>
        {receipt?.requestId ? <Text selectable style={styles.siteCount}>回执请求 ID {receipt.requestId}</Text> : null}
        {diagnostic ? <>
          <Text style={styles.siteName}>{sites[diagnostic.site]} · {diagnostic.keyword}</Text>
          <Text selectable style={styles.subtle}>{diagnostic.text}</Text>
        </> : null}
      </View> : null}
    </View> : null}
  </>;
}

function PriceTrackingPanel({ session, initialLink, onAdded, onError }: {
  session: Session; initialLink?: string; onAdded: () => void;
  onError: (cause: unknown) => void;
}) {
  const { colors } = useCornflower();
  const styles = useStyles();
  const [tracks, setTracks] = useState<PriceTrack[] | null>(null);
  const [link, setLink] = useState(initialLink ?? '');
  const [newInterval, setNewInterval] = useState('');
  const [expandedSites, setExpandedSites] = useState<Partial<Record<Site, boolean>>>({});
  const [editing, setEditing] = useState<{ id: string; minutes: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const readID = useRef(0);
  const intervalMinutes = newInterval.trim() ? readIntervalMinutes(newInterval) : undefined;
  const editedMinutes = readIntervalMinutes(editing?.minutes ?? '');
  const groups = useMemo(() => {
    const bySite: Partial<Record<Site, PriceTrack[]>> = {};
    for (const track of tracks ?? []) (bySite[track.site] ??= []).push(track);
    return (Object.keys(sites) as Site[]).flatMap(site => {
      const listings = bySite[site];
      return listings ? [{ site, listings }] : [];
    });
  }, [tracks]);

  useEffect(() => {
    if (initialLink !== undefined) {
      setLink(initialLink);
      setNewInterval('');
      setError('');
    }
  }, [initialLink]);

  const reportError = useCallback((cause: unknown) => {
    if (cause instanceof ExpiredSession) onError(cause);
    else setError((cause as Error).message);
  }, [onError]);

  const reload = useCallback(async () => {
    const id = ++readID.current;
    try {
      const current = await request<PriceTrack[]>(session, 'price-tracks');
      if (readID.current === id) {
        setTracks(current);
        setLoadError('');
      }
    } catch (cause) {
      if (readID.current === id) {
        if (cause instanceof ExpiredSession) onError(cause);
        else setLoadError((cause as Error).message);
      }
    }
  }, [session, onError]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void reload();
    }, 15_000);
    return () => {
      clearInterval(timer);
      readID.current++;
    };
  }, [reload]);

  async function change(route: string, body: object, success: string) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await request(session, route, body);
      setMessage(success);
      await reload();
      return true;
    } catch (cause) {
      reportError(cause);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addLink() {
    if (!link.trim() || intervalMinutes === null) return;
    if (await change('price-tracks', { url: link.trim(), intervalMinutes }, '已开始追踪。')) {
      onAdded();
    }
  }

  function editInterval(track: PriceTrack) {
    setError('');
    setMessage('');
    setEditing({ id: track.id, minutes: track.intervalMinutes?.toString() ?? '' });
  }

  async function saveInterval() {
    if (!editing || editedMinutes === null) return;
    if (await change('price-tracks/interval', { id: editing.id, intervalMinutes: editedMinutes }, '已保存检查间隔。')) {
      setEditing(null);
    }
  }

  function renderTrack(track: PriceTrack) {
    return <View key={track.id} style={styles.trackRow}>
      <ThemePressable accessibilityRole="link" style={styles.trackListing}
        onPress={() => openListing(track.url, onError)}>
        <Text style={styles.productName} numberOfLines={2}>{track.name}</Text>
        <Text style={styles.price}>{track.price
          ? `${track.site === 'Yahoo' ? '当前价' : '最近价格'} ${listingPrice(track.site, track.price)}`
          : track.readError || track.status === 'invalid' || track.status === 'sold_out' ? '暂无可用价格' : '等待读取价格'}</Text>
        {track.status === 'sold_out' ? <Text style={styles.warning}>{unavailableLabel(track.site)}</Text> : null}
        {track.status === 'on_sale' ? <Text style={styles.success}>{track.site === 'Yahoo' ? '竞拍中' : '在售'}</Text> : null}
        {track.checkedAt ? <Text style={styles.siteCount}>
          最近读取 {new Date(track.checkedAt).toLocaleString('zh-CN')}
        </Text> : null}
        {track.intervalMinutes ? <Text style={styles.siteCount}>每 {track.intervalMinutes} 分钟检查</Text> : null}
        {track.readError ? <Text style={styles.siteError}>{track.readError}，下次检查会重试。</Text> : null}
      </ThemePressable>
      {editing?.id === track.id ? <View style={styles.intervalEditor}>
        <Text style={styles.label}>修改检查间隔（分钟）</Text>
        <FormInput value={editing.minutes} onChangeText={minutes => setEditing({ id: track.id, minutes })}
          keyboardType="number-pad" accessibilityLabel="修改检查间隔（分钟）" autoFocus editable={!busy}
          onSubmitEditing={() => void saveInterval()} />
        {editing.minutes.trim() && editedMinutes === null
          ? <Text accessibilityRole="alert" style={styles.error}>请输入至少 1 分钟的整数。</Text> : null}
        <View style={styles.trackActions}>
          <Action label="取消" disabled={busy} onPress={() => setEditing(null)} />
          <Action label="保存间隔" disabled={busy || editedMinutes === null} onPress={() => void saveInterval()} />
        </View>
      </View> : <View style={styles.trackActions}>
        <Action label="调整频率" accessibilityLabel={`调整 ${track.name} 的检查间隔`} disabled={busy}
          onPress={() => editInterval(track)} />
        <Action label="停止追踪" disabled={busy} onPress={() => Alert.alert('停止追踪？', track.name, [
          { text: '返回', style: 'cancel' },
          { text: '停止追踪', style: 'destructive', onPress: () => void change('price-tracks/remove', { id: track.id }, '已停止追踪。') },
        ])} />
      </View>}
    </View>;
  }

  if (initialLink !== undefined) return <View style={styles.paddedPanel}>
    <Text style={styles.label}>商品链接</Text>
    <FormInput value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} keyboardType="url"
      placeholder="https://" accessibilityLabel="商品链接" onSubmitEditing={() => void addLink()} editable={!busy} />
    <Text style={styles.subtle}>支持 Mercari、Yahoo! 日拍、骏河屋和 Mandarake 的商品详情链接。</Text>
    <Text style={styles.label}>检查间隔（分钟）</Text>
    <FormInput value={newInterval} onChangeText={setNewInterval} keyboardType="number-pad" editable={!busy}
      placeholder="留空使用默认间隔" accessibilityLabel="检查间隔（分钟）" onSubmitEditing={() => void addLink()} />
    {intervalMinutes === null ? <Text accessibilityRole="alert" style={styles.error}>请输入至少 1 分钟的整数。</Text> :
      <Text style={styles.subtle}>默认日拍 2 分钟，其他站点 5 分钟。</Text>}
    <Action label="开始追踪" primary disabled={busy || !link.trim() || intervalMinutes === null} onPress={() => void addLink()} />
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
  </View>;

  return <View style={styles.sectionStack}>
    {error || loadError ? <Text accessibilityRole="alert" style={styles.error}>{error || loadError}</Text> : null}
    {message ? <Text accessibilityLiveRegion="polite" style={styles.success}>{message}</Text> : null}
    {tracks === null ? loadError ?
      <Action label="重试" onPress={() => void reload()} /> : <ActivityIndicator color={colors.primary} /> : tracks.length ? null :
      <View style={styles.paddedPanel}><Text style={styles.siteName}>暂无追踪商品</Text>
        <Text style={styles.subtle}>在发现页挑选商品，或添加商品详情链接。</Text>
      </View>}
    {groups.map(({ site, listings }) => {
      const expanded = expandedSites[site] ?? (groups.length === 1);
      const count = `${listings.length} 件追踪商品`;
      return <View key={site} style={styles.panel}>
        <ThemePressable accessibilityRole="button" aria-expanded={expanded} accessibilityLabel={`${sites[site]}，${count}`}
          onPress={() => setExpandedSites(previous => ({ ...previous, [site]: !expanded }))}
          style={styles.siteToggle}>
          <Text aria-hidden style={styles.siteCount}>{expanded ? '▾' : '▸'}</Text>
          <Text style={[styles.grow, styles.siteName]}>{sites[site]}</Text>
          <Text style={styles.siteCount}>{count}</Text>
        </ThemePressable>
        {expanded ? <View style={styles.taskList}>{listings.map(renderTrack)}</View> : null}
      </View>;
    })}
  </View>;
}

function readIntervalMinutes(value: string) {
  const text = value.trim();
  const minutes = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
}

function SiteRow({ site, group, status, tasksLoading, canRetry, onRetry, onError }: {
  site: Site; group?: SiteTasks; status?: SiteStatus; tasksLoading: boolean; canRetry: boolean;
  onRetry: (site: Site) => void; onError: (cause: unknown) => void;
}) {
  const { colors } = useCornflower();
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  const count = group?.tasks.length ?? 0;
  const name = sites[site];
  const successRate = successRateLabel(group?.yesterdaySuccessRate);
  const phoneSearchTime = group ? lastPhoneSearchLabel(group.lastPhoneSearchAt) : '';
  return <View style={styles.panel}>
    <View style={styles.siteRow}>
      <ThemePressable accessibilityRole="button"
        accessibilityLabel={`${name}${successRate ? `，${successRate}` : ''}，${count} 个定时任务${group?.adultModeSupported ? '，支持成人模式' : ''}${phoneSearchTime ? `，${phoneSearchTime}` : ''}`}
        aria-expanded={expanded} onPress={() => setExpanded(value => !value)}
        style={[styles.siteToggle, styles.searchSiteToggle]}>
        <Text aria-hidden style={styles.siteCount}>{expanded ? '▾' : '▸'}</Text>
        <View style={styles.grow}>
          <Text style={styles.siteName}>{name}</Text>
          {successRate || group?.adultModeSupported ? <Text style={styles.siteCount}>
            {[successRate, group?.adultModeSupported ? '支持成人模式' : ''].filter(Boolean).join(' · ')}
          </Text> : null}
          {phoneSearchTime ? <Text style={styles.siteCount}>{phoneSearchTime}</Text> : null}
          {status?.error ? <Text style={styles.siteError}>{status.error}</Text> : null}
        </View>
        <Text style={[styles.siteCount, status?.failed ? styles.warning : status?.succeeded && !status.running ? styles.success : undefined]}>
          {status ? siteProgress(status) : `${count} 个任务`}
        </Text>
      </ThemePressable>
      {status && !status.running && status.failed > 0 && canRetry ?
        <Action label="重试" accessibilityLabel={`重试${name}`} onPress={() => onRetry(site)} /> : null}
    </View>
    {expanded ? <View style={styles.taskList}>
      {group ? group.tasks.map(task => {
        const keyword = task.keyword || '任务关键词不可用';
        const taskSuccessRate = successRateLabel(task.yesterdaySuccessRate);
        const url = task.searchUrl;
        const adultLabel = taskAdultLabel(task);
        return <View key={task.id} style={styles.taskRow}>
          <View style={styles.grow}>
            <Text style={styles.keyword}>{keyword}
              {taskSuccessRate ? <Text style={styles.successRate}>{` · ${taskSuccessRate}`}</Text> : null}
            </Text>
            {adultLabel ? <Text style={styles.adultMode}>{adultLabel}</Text> : null}
            {task.phoneSearch || task.lastPhoneSearchAt
              ? <Text style={styles.siteCount}>{lastPhoneSearchLabel(task.lastPhoneSearchAt)}</Text> : null}
          </View>
          {url && /^https:\/\/[^\s]+$/i.test(url) ?
            <ThemePressable accessibilityRole="link" accessibilityLabel={`在${name}搜索 ${keyword}`} ink={colors.primary}
              onPress={() => openListing(url, onError)}
              style={styles.action}>
              <Text style={styles.actionText}>去原站搜索 ↗</Text>
            </ThemePressable>
            : null}
        </View>;
      }) : <Text style={styles.taskPlaceholder}>{tasksLoading ? '正在读取定时任务…' : '暂无可显示的定时任务'}</Text>}
    </View> : null}
  </View>;
}

function successRateLabel(rate?: number | null) {
  if (rate === undefined) return undefined;
  return rate === null ? '成功率 —' : `成功率 ${Number(rate.toFixed(1))}%`;
}

function lastPhoneSearchLabel(completedAt?: string) {
  const date = completedAt ? new Date(completedAt) : undefined;
  if (!date || !Number.isFinite(date.getTime())) return '暂无手机搜索记录';
  return `上次手机搜索 ${date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  })}`;
}

function siteProgress({ running, succeeded, failed, total }: SiteStatus) {
  if (running) return `${succeeded + failed}/${total} 进行中`;
  if (failed) return `${succeeded} 成功 · ${failed} 失败`;
  return `${succeeded} 项完成`;
}

function openListing(url: string, onError: (cause: unknown) => void) {
  void (async () => {
    if (Platform.OS === 'android') {
      if (!await phoneAgent?.openListing(url)) throw new Error('无法打开内置网页');
      return;
    }
    await Linking.openURL(url);
  })().catch(() => onError(new Error('无法打开网页，请检查链接和手机代理。')));
}

function unavailableLabel(site: Site) {
  if (site === 'Surugaya') return '缺货';
  if (site === 'Yahoo') return '已结束';
  return '已售出';
}

function listingPrice(site: Site, price: string) {
  return site === 'Yahoo' && /^\d+$/.test(price) ? `日元 ¥${Number(price).toLocaleString('ja-JP')}` : price;
}

function ProductThumbnail({ uri }: { uri: string }) {
  const styles = useStyles();
  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  return <View style={styles.thumbnail}>
    {status !== 'loaded' ? <Text style={styles.siteCount}>暂无图</Text> : null}
    {status !== 'failed' && /^https?:\/\/[^\s]+$/i.test(uri) ?
      <Image source={{ uri }} style={[styles.thumbnailImage, status !== 'loaded' && styles.hiddenImage]}
        resizeMode="cover" onLoad={() => setStatus('loaded')} onError={() => setStatus('failed')} /> : null}
  </View>;
}

function ProductRow({ item, onError, onTrack, actionsOpen, canDelete, onActionsChange, onDelete }: {
  item: Product; onError: (cause: unknown) => void; onTrack: (link: string) => void;
  actionsOpen: boolean; canDelete: boolean; onActionsChange: (open: boolean) => void; onDelete: () => void;
}) {
  const { colors } = useCornflower();
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const canOpen = /^https?:\/\/[^\s]+$/i.test(item.url);
  const price = listingPrice(item.site, item.price);
  const actionSpace = Math.max(space[64] + space[8], typography.labelMedium.fontSize * 2 * fontScale + space[32]);
  return <SwipeDelete open={actionsOpen} disabled={!canDelete} label={`删除 ${item.name}`}
    onOpenChange={onActionsChange} onDelete={onDelete}>
    <View>
      <ThemePressable style={styles.product} disabled={!canOpen && !actionsOpen}
        accessibilityRole="link"
        accessibilityActions={canDelete ? [{ name: 'delete', label: '删除这条动态' }] : undefined}
        onAccessibilityAction={({ nativeEvent }) => { if (canDelete && nativeEvent.actionName === 'delete') onDelete(); }}
        onPress={() => actionsOpen ? onActionsChange(false) : openListing(item.url, onError)}>
        <ProductThumbnail key={item.image} uri={item.image} />
        <View style={[styles.grow, styles.productCopy]}>
          <Text numberOfLines={1} style={styles.siteCount}>{item.site === 'Yahoo' ? 'Yahoo! 日拍' : sites[item.site]}
            {item.priceChange ? ' · 价格变动' : ''}
            {item.availabilityChange === 'restocked'
              ? <Text style={styles.success}>{item.site === 'Yahoo' ? ' · 恢复竞拍' : ' · 补货'}</Text>
              : item.sold ? <Text style={styles.warning}>{` · ${unavailableLabel(item.site)}`}</Text> : null}
          </Text>
          <Text style={[styles.productName, { minHeight: typography.titleSmall.lineHeight * 2 * fontScale }]}
            numberOfLines={2}>{item.name}</Text>
          <View style={[styles.productMeta, item.trackable && { paddingRight: actionSpace }]}>
            <Text numberOfLines={1} style={price ? styles.price : styles.siteCount}>{price || '暂无价格'}</Text>
          </View>
        </View>
      </ThemePressable>
      {item.trackable ? <ThemePressable accessibilityRole="button" accessibilityLabel={`追踪 ${item.name}`}
        ink={colors.onSecondaryContainer} onPress={() => actionsOpen ? onActionsChange(false) : onTrack(item.url)} style={styles.productTrack}>
        <Text style={styles.trackChip}>追踪</Text>
      </ThemePressable> : null}
    </View>
  </SwipeDelete>;
}

function createStyles(colors: CornflowerColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.surface },
    loading: { flex: 1 },
    page: { width: '100%', maxWidth: 620, alignSelf: 'center', paddingHorizontal: space[16], paddingTop: space[8], paddingBottom: space[24] },
    login: { gap: space[8], paddingTop: space[40] },
    screenHeader: { width: '100%', maxWidth: 620, alignSelf: 'center', minHeight: space[64], gap: space[8],
      flexDirection: 'row', alignItems: 'center', paddingHorizontal: space[16], paddingVertical: space[8] },
    screenStack: { gap: space[20] },
    sectionStack: { gap: space[8] },
    brand: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
    menma: { width: space[48], height: space[48], resizeMode: 'contain' },
    headerAvatar: { width: space[40], height: space[40], resizeMode: 'contain' },
    back: { width: space[48], minHeight: space[48], alignItems: 'center', justifyContent: 'center', borderRadius: corner.full,
      marginLeft: -space[8], overflow: 'hidden' },
    backArrow: { ...typography.headlineMedium, color: colors.primary, includeFontPadding: false },
    panel: { borderRadius: corner.medium, borderWidth: 1, borderColor: colors.outlineVariant,
      backgroundColor: colors.surfaceContainerLow, overflow: 'hidden' },
    paddedPanel: { gap: space[8], padding: space[16], borderRadius: corner.extraLarge, borderWidth: 1,
      borderColor: colors.outlineVariant, backgroundColor: colors.surfaceContainerLow },
    settingRow: { minHeight: space[64], flexDirection: 'row', alignItems: 'center', gap: space[12], padding: space[16] },
    divider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.outlineVariant },
    inlineActions: { alignItems: 'flex-start' },
    trackRow: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.outlineVariant, paddingTop: space[12] },
    trackListing: { gap: space[4] },
    trackActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end' },
    intervalEditor: { gap: space[4] },
    receiptMetrics: { flexDirection: 'row', gap: space[8], marginTop: space[8] },
    metric: { flex: 1, minWidth: 0, gap: space[4], padding: space[12],
      borderRadius: corner.medium, backgroundColor: colors.surfaceContainer },
    diagnostic: { gap: space[8], padding: space[16], backgroundColor: colors.surfaceContainerLowest },
    title: { ...typography.headlineMedium, color: colors.onSurface },
    heading: { ...typography.titleLarge, color: colors.onSurface },
    label: { ...typography.labelLarge, color: colors.onSurface, marginTop: space[8] },
    input: {
      ...typography.bodyLarge, borderWidth: 1, borderColor: colors.outline, borderRadius: corner.medium,
      minHeight: space[48], paddingHorizontal: space[16], color: colors.onSurface, backgroundColor: colors.surfaceContainerLowest,
    },
    inputFocused: {
      borderColor: colors.primary, borderWidth: 2, paddingHorizontal: space[16] - 1,
      ...(Platform.OS === 'web' ? { outlineColor: colors.primary, outlineStyle: 'solid' as const, outlineWidth: 0 } : {}),
    },
    subtle: { ...typography.bodyMedium, color: colors.onSurfaceVariant },
    grow: { flex: 1, minWidth: 0 },
    action: {
      minHeight: space[48], justifyContent: 'center', alignItems: 'center', overflow: 'hidden',
      borderRadius: corner.full, paddingHorizontal: space[12],
    },
    actionText: { ...typography.labelLarge, color: colors.primary },
    searchActions: { flexDirection: 'row', gap: space[12] },
    siteRow: { flexDirection: 'row', alignItems: 'center', paddingRight: space[4] },
    siteToggle: { flex: 1, minHeight: space[48], flexDirection: 'row', alignItems: 'center', gap: space[8], paddingHorizontal: space[12], paddingVertical: space[8] },
    searchSiteToggle: { minHeight: space[64], paddingVertical: space[12] },
    siteName: { ...typography.titleSmall, color: colors.onSurface },
    siteCount: { ...typography.bodySmall, color: colors.onSurfaceVariant },
    successRate: { ...typography.bodySmall, color: colors.onSurfaceVariant },
    success: { ...typography.labelMedium, color: colors.success },
    warning: { ...typography.bodySmall, color: colors.warning },
    siteError: { ...typography.bodySmall, color: colors.error, marginTop: space[4] },
    adultMode: { ...typography.bodySmall, color: colors.warning, marginTop: space[4] },
    taskList: { backgroundColor: colors.surfaceContainer, paddingHorizontal: space[12] },
    taskRow: {
      flexDirection: 'row', alignItems: 'center', minHeight: space[48], gap: space[8], paddingVertical: space[4],
      borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.outlineVariant,
    },
    keyword: { ...typography.labelLarge, color: colors.onSurface },
    taskPlaceholder: { ...typography.bodyMedium, color: colors.onSurfaceVariant, paddingVertical: space[12] },
    discoveryHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
      minHeight: space[48], gap: space[4], marginBottom: space[8] },
    discoveryTitle: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
    countPill: { ...typography.labelMedium, paddingHorizontal: space[8], paddingVertical: space[4], minWidth: space[24],
      borderRadius: corner.full, textAlign: 'center', color: colors.onPrimaryContainer, backgroundColor: colors.primaryContainer },
    product: { flexDirection: 'row', gap: space[12], alignItems: 'center', padding: space[12] },
    productCopy: { gap: space[4] },
    productMeta: { minHeight: space[40], justifyContent: 'center' },
    productTrack: { position: 'absolute', right: space[12], bottom: space[8], minHeight: space[48], minWidth: space[48],
      justifyContent: 'center', alignItems: 'center', borderRadius: corner.full, overflow: 'hidden' },
    trackChip: { ...typography.labelMedium, color: colors.onSecondaryContainer, backgroundColor: colors.secondaryContainer,
      borderRadius: corner.full, paddingHorizontal: space[12], paddingVertical: space[4], overflow: 'hidden' },
    thumbnail: { width: space[80], height: space[80], borderRadius: corner.medium, backgroundColor: colors.surfaceContainerHighest,
      alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    thumbnailImage: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
    hiddenImage: { opacity: 0 },
    productName: { ...typography.titleSmall, color: colors.onSurface, includeFontPadding: false },
    price: { ...typography.titleMedium, color: colors.primary, includeFontPadding: false },
    error: { ...typography.bodyMedium, color: colors.error, marginTop: space[8] },
    empty: { alignItems: 'center', gap: space[4], paddingVertical: space[24] },
  });
}

const appStyles = { light: createStyles(cornflowerColors.light), dark: createStyles(cornflowerColors.dark) };

function useStyles() {
  return appStyles[useCornflower().mode];
}
