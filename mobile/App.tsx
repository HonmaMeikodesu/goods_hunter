import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator, Alert, AppState, FlatList, Image, Linking, NativeModules, PermissionsAndroid, Platform, Pressable, StyleSheet,
  Switch, Text, TextInput, View, type TextInputProps,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { setBackgroundColorAsync } from 'expo-system-ui';
import {
  cornflowerColors, cornflowerCorner as corner, cornflowerDisabled, cornflowerSpace as space, cornflowerState,
  cornflowerType as typography, type CornflowerColors,
} from './design/menma/native';
import { CornflowerProvider, useCornflower } from './design/menma/react-native';
import {
  ExpiredSession, login, readSession, request, savePhoneSearchReceipt, saveSession, sites, submitPhoneSearch, waitForDiscoveries,
  type ActiveState, type PriceTrack, type Product, type SearchTask, type Session, type Site, type SiteStatus, type SiteTasks,
} from './api';
import { createSessionUpdater } from './software-update';
import { UpdatePanel } from './update-panel';

const watcher = require('./assets/menma/watch.png');
const waiting = require('./assets/menma/waiting.png');
type PhoneSearchResult = { pageUrl: string; items: string; diagnosticReport?: string };
const phoneSearch: { search(url: string): Promise<PhoneSearchResult | null> } | undefined =
  Platform.OS === 'android' ? NativeModules.GoodsHunterPhoneSearch : undefined;
const androidNotifications: {
  start(server: string, token: string): Promise<void>;
  resume(server: string, token: string): Promise<boolean>;
  stop(): Promise<void>;
} | undefined = Platform.OS === 'android' ? NativeModules.GoodsHunterDiscoveryNotifications : undefined;
const taskRoute = phoneSearch ? 'tasks?' + Object.keys(sites).map(site => 'phoneSearch=' + site).join('&') : 'tasks';
const disabledContainerAlpha = Math.round(cornflowerDisabled.containerOpacity * 255).toString(16).padStart(2, '0');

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
  const [taskGroups, setTaskGroups] = useState<SiteTasks[] | null>(null);
  const [tasksError, setTasksError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [phoneSearchReport, setPhoneSearchReport] = useState('');
  const [receipt, setReceipt] = useState(session.phoneSearchReceipt);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptSaveFailed, setReceiptSaveFailed] = useState(false);
  const [working, setWorking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [panel, setPanel] = useState<'updates' | 'connection' | 'tracking' | null>(null);
  const [trackingLink, setTrackingLink] = useState('');
  const list = useRef<FlatList<Product>>(null);
  const refreshID = useRef(0);
  const tasksRequestID = useRef(0);
  const busy = useRef(false);
  const exit = useRef(onExit);
  exit.current = onExit;
  const running = state?.sites.some(site => site.running) ?? false;
  const updateAvailable = update.apk !== null || update.status === 'ready';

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

  async function act(route: string, body: object) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setNotice('');
    setError('');
    refreshID.current++;
    try {
      if (route === 'viewed') {
        await request(session, route, body);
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

  async function searchOnPhone(site: Site, task: SearchTask) {
    if (busy.current || !state?.active || !task.searchUrl || !phoneSearch) return;
    busy.current = true;
    setWorking(true);
    setNotice('');
    setError('');
    setPhoneSearchReport('');
    let diagnosticReport: string | undefined;
    let uploadStarted = false;
    try {
      const result = await phoneSearch.search(task.searchUrl);
      if (!result) return;
      diagnosticReport = result.diagnosticReport;
      const items: unknown = JSON.parse(result.items);
      if (!Array.isArray(items)) throw new Error('手机搜索返回的商品列表无法读取。');
      uploadStarted = true;
      if (diagnosticReport) setPhoneSearchReport(`${diagnosticReport}\n上传　已发起，等待服务端确认`);
      const nextReceipt = await submitPhoneSearch(session, site, { taskId: task.id, pageUrl: result.pageUrl, items });
      if (diagnosticReport) setPhoneSearchReport(`${diagnosticReport}\n上传　服务端已确认`);
      setReceipt(nextReceipt);
      setReceiptOpen(true);
      setReceiptSaveFailed(false);
      try {
        await savePhoneSearchReceipt(session, nextReceipt);
      } catch {
        setReceiptSaveFailed(true);
      }
      await Promise.all([refresh(), refreshTasks()]);
    } catch (cause) {
      const report = diagnosticReport && `${diagnosticReport}\n上传　${uploadStarted ? '已发起，未取得成功回执' : '未发起'}`;
      if (report) setPhoneSearchReport(report);
      showError(report && cause instanceof ExpiredSession ? new ExpiredSession(`${cause.message}\n\n${report}`) : cause);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  const siteRows = (Object.keys(sites) as Site[]).flatMap(site => {
    const group = taskGroups?.find(row => row.site === site);
    const status = state?.sites.find(row => row.site === site);
    return group || status ? [{ site, group, status }] : [];
  });

  function trackProduct(link: string) {
    setTrackingLink(link);
    setPanel('tracking');
    list.current?.scrollToOffset({ offset: 0, animated: true });
  }

  return <FlatList ref={list} data={products} keyExtractor={item => item.id}
    keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}
    refreshing={refreshing} onRefresh={async () => {
      setRefreshing(true);
      await Promise.all([refresh(), refreshTasks()]);
      setRefreshing(false);
    }}
    ListHeaderComponent={<>
      <View style={styles.masthead}>
        <View style={styles.brand}><Image source={watcher} style={styles.menma} /><Text style={styles.title}>谷子猎手</Text></View>
        <View style={styles.headerActions}>
          <Action label="商品追踪" selected={panel === 'tracking'}
            onPress={() => setPanel(value => value === 'tracking' ? null : 'tracking')} />
          <Action label={panel === 'updates' ? '收起更新' : updateAvailable ? '发现新版' : '应用更新'}
            accessibilityLabel="应用更新" selected={panel === 'updates'}
            onPress={() => setPanel(value => value === 'updates' ? null : 'updates')} />
          <Action label={panel === 'connection' ? '收起设置' : '连接设置'}
            selected={panel === 'connection'} onPress={() => setPanel(value => value === 'connection' ? null : 'connection')} />
        </View>
      </View>
      {panel === 'tracking' ? <PriceTrackingPanel session={session} link={trackingLink} setLink={setTrackingLink}
        onError={showError} notificationsOff={!!androidNotifications && !notificationsEnabled}
        notificationBusy={notificationBusy} enableNotifications={() => void toggleNotifications()} /> : null}
      {panel === 'updates' ? <UpdatePanel updater={updater} /> : null}
      {panel === 'connection' ? <View style={styles.settings}>
        <Text style={styles.subtle}>{state ? '已验证连接 · ' : ''}{session.server}</Text>
        <Action label="退出登录" onPress={() => onExit()} />
      </View> : null}
      {state && receipt ? <View style={styles.receipt}>
        <Action label={receiptOpen ? '收起同步回执' : '查看同步回执'} onPress={() => setReceiptOpen(value => !value)} />
        {receiptOpen ? <>
          <Text style={styles.success}>{sites[receipt.site]}同步成功</Text>
          <Text selectable style={styles.subtle}>
            {new Date(receipt.receivedAt).toLocaleString('zh-CN')}{"\n"}
            {`本页提取 ${receipt.extracted} 件\n服务端接受 ${receipt.found === null ? '未知' : `${receipt.found} 件`}`}
            {receipt.requestId ? `\n请求 ID ${receipt.requestId}` : ''}
          </Text>
          {receiptSaveFailed ? <Text style={styles.warning}>这次回执暂时只能在当前会话查看。</Text> : null}
        </> : null}
      </View> : null}
      {state ? <>
        <View style={styles.mode}>
          <View style={styles.grow}>
            <Text style={styles.modeTitle}>{state.active ? '主动模式' : '被动模式'}</Text>
            <Text style={styles.subtle}>{state.active ? '定时采集的新品会攒在这里，随时可以手动搜索。' : '打开 App 时实时更新「最新发现」，后台的更新会保留。'}</Text>
            {androidNotifications && (panel !== 'tracking' || notificationsEnabled) ?
              <Action label={notificationsEnabled ? '关闭系统通知' : '开启系统通知'} disabled={notificationBusy}
                onPress={() => void toggleNotifications()} /> : null}
          </View>
          <Switch value={state.active} onValueChange={active => void act('mode', { active })} disabled={working}
            accessibilityLabel="主动模式" trackColor={{ false: colors.surfaceContainerHighest, true: colors.primary }}
            thumbColor={state.active ? colors.onPrimary : colors.outline} />
        </View>
        {state.active ? <Action primary label={running ? '正在搜索…' : '搜索最新商品'} disabled={working || running}
          onPress={() => void act('scan', {})} /> : null}
        {siteRows.length ? <View style={styles.siteList}>
          {siteRows.map(row => <SiteRow key={row.site} {...row} tasksLoading={!taskGroups && !tasksError}
            canRetry={state.active && !working} onRetry={site => void act('scan', { site })} onError={showError}
            onPhoneSearch={state.active && phoneSearch ? task => void searchOnPhone(row.site, task) : undefined} working={working} />)}
        </View> : null}
        {tasksError ? <Text accessibilityRole="alert" style={styles.error}>{tasksError}</Text> : null}
      </> : error ? <Action label="重新连接" onPress={() => void Promise.all([refresh(), refreshTasks()])} /> : <ActivityIndicator color={colors.primary} />}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.subtle}>{notice}</Text> : null}
      {phoneSearchReport ? <Text selectable style={styles.subtle}>{phoneSearchReport}</Text> : null}
      <View style={styles.section}>
        <Text style={styles.heading}>最新发现{products.length ? ` · ${products.length}` : ''}</Text>
        {products.length ? <Action label="全部标为已看" disabled={working}
          onPress={() => void act('viewed', { ids: products.map(item => item.id) })} /> : null}
      </View>
    </>}
    renderItem={({ item }) => <ProductRow item={item} onError={showError} onTrack={trackProduct} />}
    ListEmptyComponent={<View style={styles.empty}><Image source={waiting} style={styles.menma} />
      <Text style={styles.subtle}>{running ? '搜索结果会陆续出现在这里。' : '暂时没有未看的商品动态。'}</Text></View>}
  />;
}

function PriceTrackingPanel({ session, link, setLink, onError, notificationsOff, notificationBusy, enableNotifications }: {
  session: Session; link: string; setLink: (value: string) => void; onError: (cause: unknown) => void;
  notificationsOff: boolean; notificationBusy: boolean; enableNotifications: () => void;
}) {
  const styles = useStyles();
  const [tracks, setTracks] = useState<PriceTrack[] | null>(null);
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
      setLink('');
      setNewInterval('');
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
      <Pressable accessibilityRole="link" style={styles.trackListing}
        onPress={() => openListing(track.url, onError)}>
        <Text style={styles.productName} numberOfLines={2}>{track.name}</Text>
        {!track.appAlerts ? <Text style={styles.siteCount}>已有单品监控</Text> : null}
        <Text style={styles.price}>{track.price
          ? `${track.site === 'Yahoo' ? '当前价' : '最近价格'} ${track.price}`
          : track.readError || track.status === 'invalid' || track.status === 'sold_out' ? '暂无可用价格' : '等待读取价格'}</Text>
        {track.status === 'sold_out' ? <Text style={styles.warning}>{unavailableLabel(track.site)}</Text> : null}
        {track.status === 'on_sale' ? <Text style={styles.success}>{track.site === 'Yahoo' ? '竞拍中' : '在售'}</Text> : null}
        {track.checkedAt ? <Text style={styles.siteCount}>
          最近读取 {new Date(track.checkedAt).toLocaleString('zh-CN')}
        </Text> : null}
        {track.intervalMinutes ? <Text style={styles.siteCount}>每 {track.intervalMinutes} 分钟检查</Text> : null}
        {track.readError ? <Text style={styles.siteError}>{track.readError}，下次检查会重试。</Text> : null}
      </Pressable>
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
        {track.appAlerts ? <>
          <Action label="调整频率" accessibilityLabel={`调整 ${track.name} 的检查间隔`} disabled={busy}
            onPress={() => editInterval(track)} />
          <Action label="停止追踪" disabled={busy} onPress={() => Alert.alert('停止追踪？', track.name, [
            { text: '返回', style: 'cancel' },
            { text: '停止追踪', style: 'destructive', onPress: () => void change('price-tracks/remove', { id: track.id }, '已停止追踪。') },
          ])} />
        </> : <Action label="改用 App 追踪" disabled={busy}
          onPress={() => void change('price-tracks', { url: track.url }, '已开始追踪。')} />}
      </View>}
    </View>;
  }

  return <View style={styles.trackingPanel}>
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
    {notificationsOff ? <Action label="开启系统通知" disabled={notificationBusy} onPress={enableNotifications} /> : null}
    {error || loadError ? <Text accessibilityRole="alert" style={styles.error}>{error || loadError}</Text> : null}
    {message ? <Text accessibilityLiveRegion="polite" style={styles.success}>{message}</Text> : null}
    {tracks === null ? loadError ?
      <Action label="重试" onPress={() => void reload()} /> : <ActivityIndicator /> :
      tracks.length === 0 ? <Text style={styles.subtle}>暂无追踪商品。</Text> : null}
    {groups.length > 0 ? <View style={styles.siteList}>
      {groups.map(({ site, listings }) => {
        const expanded = expandedSites[site] ?? (groups.length === 1);
        const count = `${listings.length} 件追踪商品`;
        return <View key={site} style={styles.siteGroup}>
          <Pressable accessibilityRole="button" aria-expanded={expanded} accessibilityLabel={`${sites[site]}，${count}`}
            onPress={() => setExpandedSites(previous => ({ ...previous, [site]: !expanded }))}
            style={({ pressed }) => [styles.siteToggle, pressed && styles.selected]}>
            <Text style={styles.siteCount}>{expanded ? '▾' : '▸'}</Text>
            <Text style={[styles.grow, styles.siteName]}>{sites[site]}</Text>
            <Text style={styles.siteCount}>{count}</Text>
          </Pressable>
          {expanded ? <View style={styles.taskList}>{listings.map(renderTrack)}</View> : null}
        </View>;
      })}
    </View> : null}
  </View>;
}

function readIntervalMinutes(value: string) {
  const text = value.trim();
  const minutes = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
}

function SiteRow({ site, group, status, tasksLoading, canRetry, onRetry, onError, onPhoneSearch, working }: {
  site: Site; group?: SiteTasks; status?: SiteStatus; tasksLoading: boolean; canRetry: boolean;
  onRetry: (site: Site) => void; onError: (cause: unknown) => void;
  onPhoneSearch?: (task: SearchTask) => void; working: boolean;
}) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  const count = group?.tasks.length ?? 0;
  const name = sites[site];
  const successRate = successRateLabel(group?.yesterdaySuccessRate);
  const phoneSearchTime = group ? lastPhoneSearchLabel(group.lastPhoneSearchAt) : '';
  return <View style={styles.siteGroup}>
    <View style={styles.siteRow}>
      <Pressable accessibilityRole="button"
        accessibilityLabel={`${name}${successRate ? `，${successRate}` : ''}，${count} 个定时任务${group?.adultModeSupported ? '，支持成人模式' : ''}${phoneSearchTime ? `，${phoneSearchTime}` : ''}`}
        aria-expanded={expanded} onPress={() => setExpanded(value => !value)}
        style={({ pressed }) => [styles.siteToggle, pressed && styles.selected]}>
        <Text style={styles.siteCount}>{expanded ? '▾' : '▸'}</Text>
        <View style={styles.grow}>
          <Text style={styles.siteName}>{name}
            {successRate ? <Text style={styles.successRate}>{` · ${successRate}`}</Text> : null}
          </Text>
          {group?.adultModeSupported ? <Text style={styles.adultMode}>支持成人模式</Text> : null}
          {phoneSearchTime ? <Text style={styles.siteCount}>{phoneSearchTime}</Text> : null}
          {status?.error ? <Text style={styles.siteError}>{status.error}</Text> : null}
        </View>
        <Text style={[styles.siteCount, status?.failed ? styles.warning : status?.succeeded && !status.running ? styles.success : undefined]}>
          {status ? siteProgress(status) : `${count} 个任务`}
        </Text>
      </Pressable>
      {status && !status.running && status.failed > 0 && canRetry ?
        <Action label="重试" accessibilityLabel={`重试${name}`} onPress={() => onRetry(site)} /> : null}
    </View>
    {expanded ? <View style={styles.taskList}>
      {group ? group.tasks.map(task => {
        const keyword = task.keyword || '任务关键词不可用';
        const taskSuccessRate = successRateLabel(task.yesterdaySuccessRate);
        const url = task.searchUrl;
        let adultLabel = task.includesAdultCategory ? '含成人分类' : '';
        if (task.adultMode) adultLabel = task.adultOnly ? '仅成人' : '成人模式';
        return <View key={task.id} style={styles.taskRow}>
          <View style={styles.grow}>
            <Text style={styles.keyword}>{keyword}
              {taskSuccessRate ? <Text style={styles.successRate}>{` · ${taskSuccessRate}`}</Text> : null}
            </Text>
            {adultLabel ? <Text style={styles.adultMode}>{adultLabel}</Text> : null}
            {task.phoneSearch || task.lastPhoneSearchAt
              ? <Text style={styles.siteCount}>{lastPhoneSearchLabel(task.lastPhoneSearchAt)}</Text> : null}
          </View>
          {url && /^https:\/\/[^\s]+$/i.test(url) ? <View style={styles.taskActions}>
            {task.phoneSearch && onPhoneSearch ? <Action label="用手机搜索" disabled={working}
              accessibilityLabel={`用手机搜索 ${keyword}`} onPress={() => onPhoneSearch(task)} /> : null}
            <Pressable accessibilityRole="link" accessibilityLabel={`在${name}搜索 ${keyword}`}
              onPress={() => void Linking.openURL(url).catch(() => onError(new Error('无法打开站点搜索页。')))}
              style={({ pressed }) => [styles.action, pressed && styles.selected]}>
              <Text style={styles.actionText}>去原站搜索 ↗</Text>
            </Pressable>
          </View> : null}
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
  void Linking.openURL(url).catch(() => onError(new Error('无法打开商品链接。')));
}

function unavailableLabel(site: Site) {
  if (site === 'Surugaya') return '缺货';
  if (site === 'Yahoo') return '已结束';
  return '已售出';
}

function ProductRow({ item, onError, onTrack }: {
  item: Product; onError: (cause: unknown) => void; onTrack: (link: string) => void;
}) {
  const styles = useStyles();
  const [badImage, setBadImage] = useState(false);
  const canOpen = /^https?:\/\/[^\s]+$/i.test(item.url);
  return <View style={styles.productCard}>
    <Pressable style={({ pressed }) => [styles.product, pressed && styles.productPressed]} disabled={!canOpen} accessibilityRole="link"
      onPress={() => openListing(item.url, onError)}>
      {item.image && !badImage && /^https?:\/\//i.test(item.image) ?
        <Image source={{ uri: item.image }} style={styles.thumbnail} resizeMode="cover" onError={() => setBadImage(true)} /> :
        <View style={[styles.thumbnail, styles.noImage]}><Text style={styles.siteCount}>暂无图</Text></View>}
      <View style={styles.grow}>
        <Text style={styles.siteCount}>{sites[item.site]}{item.priceChange ? ' · 价格变动' : ''}
          {item.availabilityChange === 'restocked'
            ? <Text style={styles.success}>{item.site === 'Yahoo' ? ' · 恢复竞拍' : ' · 补货'}</Text>
            : item.sold ? <Text style={styles.warning}>{` · ${unavailableLabel(item.site)}`}</Text> : null}
        </Text>
        <Text style={styles.productName} numberOfLines={2}>{item.name}</Text>
        {item.price ? <Text style={styles.price}>{item.price}</Text> : null}
      </View>
    </Pressable>
    {item.trackable ? <View style={styles.productActions}>
      <Action label="追踪商品" accessibilityLabel={`追踪 ${item.name}`} onPress={() => onTrack(item.url)} />
    </View> : null}
  </View>;
}

function Action({ label, onPress, disabled, primary, selected, accessibilityLabel }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; selected?: boolean; accessibilityLabel?: string;
}) {
  const { colors } = useCornflower();
  const styles = useStyles();
  const foreground = primary ? colors.onBrand : selected ? colors.onPrimaryContainer : colors.primary;
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, selected }}
    disabled={disabled} onPress={onPress} style={[styles.action, selected && styles.selected, primary && styles.primary, disabled && styles.disabled]}>
    {({ pressed }) => <>
      {pressed ? <View pointerEvents="none" style={[styles.pressLayer, { backgroundColor: foreground }]} /> : null}
      <Text style={[styles.actionText, { color: foreground }, disabled && styles.disabledText]}>{label}</Text>
    </>}
  </Pressable>;
}

function createStyles(colors: CornflowerColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.surface },
    loading: { flex: 1 },
    page: { width: '100%', maxWidth: 620, alignSelf: 'center', paddingHorizontal: space[20], paddingTop: space[12], paddingBottom: space[32] },
    login: { gap: space[8], paddingTop: space[40] },
    masthead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space[12] },
    headerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space[4], marginLeft: 'auto' },
    brand: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
    menma: { width: space[48], height: space[48], resizeMode: 'contain' },
    settings: { gap: space[8], padding: space[12], borderRadius: corner.medium, backgroundColor: colors.surfaceContainerLow },
    trackingPanel: { gap: space[8], padding: space[12], borderRadius: corner.large, backgroundColor: colors.surfaceContainerLow },
    trackRow: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.outlineVariant },
    trackListing: { gap: space[4], paddingTop: space[8] },
    trackActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end' },
    intervalEditor: { gap: space[4] },
    receipt: { alignItems: 'flex-start', paddingBottom: space[8] },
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
    mode: {
      flexDirection: 'row', alignItems: 'center', gap: space[12], backgroundColor: colors.surfaceContainer,
      borderRadius: corner.large, padding: space[16], marginVertical: space[12],
    },
    modeTitle: { ...typography.titleMedium, color: colors.onSurface, marginBottom: space[4] },
    subtle: { ...typography.bodyMedium, color: colors.onSurfaceVariant },
    grow: { flex: 1, minWidth: 0 },
    action: {
      minHeight: space[48], justifyContent: 'center', alignItems: 'center', overflow: 'hidden',
      borderRadius: corner.full, paddingHorizontal: space[12],
    },
    actionText: { ...typography.labelLarge, color: colors.primary },
    primary: { backgroundColor: colors.brand, borderWidth: 1, borderColor: colors.brandOutline, marginTop: space[4] },
    selected: { backgroundColor: colors.primaryContainer },
    pressLayer: { ...StyleSheet.absoluteFill, opacity: cornflowerState.pressedStateLayerOpacity },
    disabled: { backgroundColor: `${colors.onSurface}${disabledContainerAlpha}`, borderColor: 'transparent' },
    disabledText: { color: colors.onSurface, opacity: cornflowerDisabled.contentOpacity },
    siteList: {
      borderRadius: corner.medium, borderColor: colors.outlineVariant, borderWidth: 1,
      backgroundColor: colors.surfaceContainerLow, marginTop: space[12], overflow: 'hidden',
    },
    siteGroup: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.outlineVariant },
    siteRow: { flexDirection: 'row', alignItems: 'center', paddingRight: space[4] },
    siteToggle: { flex: 1, minHeight: space[48], flexDirection: 'row', alignItems: 'center', gap: space[8], paddingHorizontal: space[12], paddingVertical: space[8] },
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
    taskActions: { alignItems: 'flex-end' },
    keyword: { ...typography.labelLarge, color: colors.onSurface },
    taskPlaceholder: { ...typography.bodyMedium, color: colors.onSurfaceVariant, paddingVertical: space[12] },
    section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: space[48], marginTop: space[8] },
    productCard: {
      backgroundColor: colors.surfaceContainerLow, borderRadius: corner.medium, borderWidth: 1,
      borderColor: colors.outlineVariant, marginBottom: space[8], overflow: 'hidden',
    },
    product: { flexDirection: 'row', gap: space[12], alignItems: 'center', padding: space[8] },
    productActions: { alignItems: 'flex-end' },
    productPressed: { backgroundColor: colors.surfaceContainerHigh },
    thumbnail: { width: 76, height: 76, borderRadius: corner.small, backgroundColor: colors.surfaceContainerHighest },
    noImage: { alignItems: 'center', justifyContent: 'center' },
    productName: { ...typography.titleSmall, color: colors.onSurface, marginTop: space[4] },
    price: { ...typography.titleMedium, color: colors.primary, marginTop: space[4] },
    error: { ...typography.bodyMedium, color: colors.error, marginTop: space[8] },
    empty: { alignItems: 'center', gap: space[4], paddingVertical: space[24] },
  });
}

const appStyles = { light: createStyles(cornflowerColors.light), dark: createStyles(cornflowerColors.dark) };

function useStyles() {
  return appStyles[useCornflower().mode];
}
