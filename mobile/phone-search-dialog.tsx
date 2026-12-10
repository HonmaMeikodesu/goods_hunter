import { useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Action, ThemePressable } from './action';
import { ExpiredSession, sites } from './api';
import {
  cornflowerColors, cornflowerCorner as corner, cornflowerDisabled, cornflowerSpace as space, cornflowerType as typography,
  type CornflowerColors,
} from './design/menma/native';
import { useCornflower } from './design/menma/react-native';
import {
  checkSelectedPhoneTasks, type PhoneSearchBrowser, type PhoneSearchCheck, type PhoneSearchChoice, type PhoneSearchGroup,
  type PhoneSearchSync,
} from './phone-search-batch';

type TaskState = { status: PhoneSearchCheck | 'done' | 'paused' | 'failed'; detail?: string };
const checkLabels: Record<TaskState['status'], string> = {
  ready: '等待自动提取',
  login: '需要登录或追加认证',
  'auth-unconfirmed': '无法确认 Yahoo 登录状态',
  verification: '需要人工验证',
  'access-denied': '站点拒绝访问，请查看网页',
  'rate-limited': '站点暂时限流',
  'network-error': '网页加载失败',
  timeout: '网页检查超时',
  'wrong-page': '网页未回到该任务的结果页',
  'redirected-home': '站点将搜索跳回了官网首页',
  'invalid-cards': '部分商品的名称或详情链接无法读取',
  'invalid-prices': '部分商品的价格无法读取',
  'too-many-cards': '结果页商品数超过读取上限',
  'too-large': '本页商品数据超过大小上限',
  'script-error': '读取网页时出错',
  'unreadable-results': '无法读取本页商品数据',
  'not-ready': '未确认有效的商品列表',
  'invalid-url': '任务链接无效，请刷新任务',
  done: '已同步',
  paused: '已暂停',
  failed: '同步未完成',
};

function checkLabel(choice: PhoneSearchChoice, result: TaskState) {
  if (result.status === 'verification' && choice.site === 'Surugaya') return '需要完成 Cloudflare 人工验证';
  return checkLabels[result.status];
}

export function PhoneSearchDialog({ groups, active, browser, onExtract, onClose }: {
  groups: PhoneSearchGroup[]; active: boolean; browser: PhoneSearchBrowser;
  onExtract: (task: PhoneSearchChoice) => Promise<PhoneSearchSync | null>; onClose: () => void;
}) {
  const { colors, mode, reducedMotion } = useCornflower();
  const styles = dialogStyles[mode];
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Record<string, TaskState> | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const busy = useRef(false);
  const activeMode = useRef(active);
  activeMode.current = active;

  const allTasks = groups.flatMap(group => group.tasks);
  const selected = allTasks.filter(task => picked.has(task.key));
  const unfinished = results ? selected.filter(task => results[task.key]?.status !== 'done') : [];
  const completed = selected.length - unfinished.length;

  function toggleTasks(tasks: PhoneSearchChoice[]) {
    if (busy.current) return;
    setPicked(previous => {
      const next = new Set(previous);
      const clear = tasks.every(task => previous.has(task.key));
      for (const task of tasks) {
        if (clear) next.delete(task.key);
        else next.add(task.key);
      }
      return next;
    });
  }

  function toggleSite(site: string) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return next;
    });
  }

  async function run(label: string, work: () => Promise<void>) {
    if (busy.current || !activeMode.current) return;
    busy.current = true;
    setError('');
    setProgress(label);
    try {
      await work();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setProgress('');
      busy.current = false;
    }
  }

  async function inspectAndSearch(tasks: PhoneSearchChoice[]) {
    const checked = await checkSelectedPhoneTasks(tasks, pages => activeMode.current ? browser.check(pages) : Promise.resolve(null));
    if (checked === null || !activeMode.current) return;
    setResults(previous => ({
      ...previous,
      ...Object.fromEntries(Object.entries(checked).map(([key, status]) => [key, { status }])),
    }));
    await extractReady(tasks.filter(task => checked[task.key] === 'ready'));
  }

  async function prepare(task: PhoneSearchChoice) {
    if (await browser.prepare(task.url) && activeMode.current) {
      setProgress('正在重新检查网页…');
      await inspectAndSearch(unfinished.filter(other => other.site === task.site));
    }
  }

  async function extractReady(ready: PhoneSearchChoice[]) {
    for (const [index, task] of ready.entries()) {
      if (!activeMode.current) break;
      setProgress(`正在自动提取 ${index + 1} / ${ready.length} · ${sites[task.site]}`);
      let result: TaskState;
      let interrupted = false;
      try {
        const sync = await onExtract(task);
        interrupted = sync === null;
        result = sync?.status === 'done' ? { status: 'done', detail: `提取 ${sync.receipt.extracted} 件` }
          : { status: sync?.status ?? 'paused' };
      } catch (cause) {
        result = { status: 'failed', detail: (cause as Error).message };
        interrupted = cause instanceof ExpiredSession;
      }
      setResults(previous => ({ ...previous, [task.key]: result }));
      if (interrupted) break;
    }
  }

  function dismiss() {
    if (!busy.current) onClose();
  }

  function returnToSelection() {
    if (busy.current) return;
    setResults(null);
    setShowCompleted(false);
    setError('');
  }

  function reviewTasks(done: boolean) {
    return groups.map(({ site, tasks }) => {
      const reviewed = tasks.filter(task => picked.has(task.key) && (results?.[task.key]?.status === 'done') === done);
      if (!reviewed.length) return null;
      return <View style={styles.group} key={site}>
        <Text style={styles.groupTitle}>{sites[site]}</Text>
        {reviewed.map(task => {
          const result = results?.[task.key] ?? { status: 'not-ready' };
          const good = result.status === 'ready' || result.status === 'done';
          const repairable = !good && !['invalid-url', 'paused', 'failed'].includes(result.status);
          return <View style={styles.result} key={task.key}>
            <View style={styles.grow}>
              <Text style={styles.keyword}>{task.keyword}</Text>
              {task.adultLabel ? <Text style={styles.subtitle}>{task.adultLabel}</Text> : null}
              <Text style={[styles.status, good ? styles.good : styles.attention]}>{checkLabel(task, result)}</Text>
              {result.detail ? <Text selectable style={styles.subtitle}>{result.detail}</Text> : null}
            </View>
            {repairable ? <Action label="打开网页" accessibilityLabel={`打开${sites[site]}网页处理 ${task.keyword}`}
              disabled={!!progress || !active} onPress={() => void run('等待网页处理…', () => prepare(task))} /> : null}
          </View>;
        })}
      </View>;
    });
  }

  return <Modal visible transparent animationType={reducedMotion ? 'none' : 'fade'} onRequestClose={dismiss}>
    <View style={styles.backdrop}>
      <View style={styles.dialog} accessibilityViewIsModal>
        <Text accessibilityRole="header" style={styles.title}>用手机搜索</Text>
        {results ? <Text style={styles.subtitle} accessibilityLiveRegion="polite">
          已同步 {completed} 项 · 待处理 {unfinished.length} 项
        </Text> : <View style={styles.toolbar}>
          <Text style={styles.subtitle} accessibilityLiveRegion="polite">已选 {selected.length} / {allTasks.length} 项</Text>
          <Action label={selected.length === allTasks.length ? '取消全选' : '全选'} disabled={!!progress}
            onPress={() => toggleTasks(allTasks)} />
        </View>}
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          {results ? <>
            {reviewTasks(false)}
            {completed > 0 ? <ThemePressable accessibilityRole="button" aria-expanded={showCompleted} ink={colors.primary}
              onPress={() => setShowCompleted(value => !value)} style={styles.completedToggle}>
              <Text style={styles.expandLabel}>{showCompleted ? '收起已同步任务' : '查看已同步任务'}</Text>
            </ThemePressable> : null}
            {showCompleted ? reviewTasks(true) : null}
          </> : groups.map(({ site, tasks }) => {
            const count = tasks.filter(task => picked.has(task.key)).length;
            const open = expanded.has(site);
            return <View style={styles.group} key={site}>
              <View style={styles.groupHeader}>
                <Choice label={sites[site]} detail={`${count} / ${tasks.length} 项`}
                  checked={count === tasks.length ? true : count === 0 ? false : 'mixed'}
                  disabled={!!progress} onPress={() => toggleTasks(tasks)} />
                <ThemePressable accessibilityRole="button" aria-expanded={open} ink={colors.primary}
                  accessibilityLabel={`${open ? '收起' : '展开'}${sites[site]}`} disabled={!!progress}
                  onPress={() => toggleSite(site)} style={styles.expand}>
                  <Text style={styles.expandLabel}>{open ? '收起' : '展开'}</Text>
                </ThemePressable>
              </View>
              {open ? <View style={styles.children}>{tasks.map(task => <Choice key={task.key} label={task.keyword}
                detail={task.adultLabel} checked={picked.has(task.key)} disabled={!!progress} onPress={() => toggleTasks([task])} />)}</View> : null}
            </View>;
          })}
        </ScrollView>
        {progress ? <View style={styles.progress} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.primary} /><Text style={styles.subtitle}>{progress}</Text>
        </View> : null}
        {error || !active ? <Text accessibilityRole="alert" style={styles.error}>
          {error || '切回主动模式后可以继续使用手机搜索。'}
        </Text> : null}
        <View style={styles.footer}>
          <Action label="关闭" onPress={dismiss} disabled={!!progress} />
          {results ? <>
            <Action label="返回选择" disabled={!!progress} onPress={returnToSelection} />
            {unfinished.length ? <Action label="重试未完成" disabled={!!progress || !active}
              onPress={() => void run('正在重新检查网页…', () => inspectAndSearch(unfinished))} /> : null}
          </> : <Action primary label="开始搜索" disabled={!selected.length || !!progress || !active}
            onPress={() => void run('正在检查网页…', () => inspectAndSearch(selected))} />}
        </View>
      </View>
    </View>
  </Modal>;
}

function Choice({ label, detail, checked, onPress, disabled }: {
  label: string; detail: string; checked: boolean | 'mixed'; onPress: () => void; disabled: boolean;
}) {
  const styles = dialogStyles[useCornflower().mode];
  return <ThemePressable accessibilityRole="checkbox" aria-checked={checked}
    accessibilityLabel={detail ? `${label}，${detail}` : label} disabled={disabled} onPress={onPress}
    style={[styles.choice, disabled && styles.disabled]}>
    <View style={[styles.checkbox, checked && styles.checked]}>
      <Text style={styles.checkmark}>{checked === true ? '✓' : checked === 'mixed' ? '−' : ''}</Text>
    </View>
    <View style={styles.grow}>
      <Text style={styles.keyword}>{label}</Text>
      {detail ? <Text style={styles.subtitle}>{detail}</Text> : null}
    </View>
  </ThemePressable>;
}

function createStyles(colors: CornflowerColors) {
  return StyleSheet.create({
    backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space[16], backgroundColor: `${colors.scrim}80` },
    dialog: {
      width: '100%', maxWidth: 560, maxHeight: '94%', gap: space[8], padding: space[16],
      borderRadius: corner.extraLarge, backgroundColor: colors.surfaceContainerHigh,
    },
    title: { ...typography.headlineSmall, color: colors.onSurface },
    subtitle: { ...typography.bodySmall, color: colors.onSurfaceVariant },
    keyword: { ...typography.titleSmall, color: colors.onSurface },
    toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
    footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap' },
    scroll: { flexGrow: 0, flexShrink: 1 },
    group: {
      borderRadius: corner.medium, backgroundColor: colors.surfaceContainerLow, overflow: 'hidden',
      marginBottom: space[8],
    },
    groupHeader: { flexDirection: 'row', alignItems: 'center', paddingRight: space[4] },
    groupTitle: { ...typography.titleSmall, color: colors.onSurface, padding: space[12] },
    choice: {
      flex: 1, flexDirection: 'row', alignItems: 'center', gap: space[12],
      minHeight: space[48], paddingHorizontal: space[12], paddingVertical: space[8],
    },
    grow: { flex: 1, minWidth: 0 },
    expand: { minHeight: space[48], justifyContent: 'center', paddingHorizontal: space[12], borderRadius: corner.full, overflow: 'hidden' },
    expandLabel: { ...typography.labelMedium, color: colors.primary },
    completedToggle: { minHeight: space[48], justifyContent: 'center', paddingHorizontal: space[12],
      borderRadius: corner.medium, marginBottom: space[8], backgroundColor: colors.surfaceContainerLow, overflow: 'hidden' },
    disabled: { opacity: cornflowerDisabled.contentOpacity },
    checkbox: {
      width: space[20], height: space[20], borderWidth: 1, borderColor: colors.outline,
      alignItems: 'center', justifyContent: 'center', borderRadius: corner.extraSmall,
    },
    checked: { backgroundColor: colors.primary, borderColor: colors.primary },
    checkmark: { ...typography.labelMedium, color: colors.onPrimary, includeFontPadding: false },
    children: { paddingLeft: space[16], backgroundColor: colors.surfaceContainer },
    result: {
      flexDirection: 'row', alignItems: 'center', padding: space[12], gap: space[8],
      borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.outlineVariant,
    },
    status: { ...typography.labelMedium, marginTop: space[4] },
    good: { color: colors.success },
    attention: { color: colors.warning },
    progress: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
    error: { ...typography.bodySmall, color: colors.error },
  });
}

const dialogStyles = { light: createStyles(cornflowerColors.light), dark: createStyles(cornflowerColors.dark) };
