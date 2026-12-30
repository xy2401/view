import { AppSelect } from '../AppSelect'
import { maxSpreadGap } from '../viewers/spreadPreferences'
import { useReadAloud } from '../viewers/useReadAloud'
import { VoiceSelect } from '../viewers/VoiceSelect'
import { Range, Toggle, type Group, type Row } from './SettingControls'

const names = {
  image: '图片', archive: '漫画', epub: 'EPUB', pdf: 'PDF', office: 'Office', psd: 'PSD', feed: '媒体流',
}
type Choice = [string | number | null | undefined, string]
const layouts: Choice[] = [['auto', '自动单双页'], ['single', '单页'], ['double', '双页']]
const rotations: Choice[] = [0, 90, 180, 270].map((n) => [n, n + '°'])
const imageZoom = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8]
const pdfZoom = Array.from({ length: 11 }, (_, i) => (i + 2) / 4)
const officeZoom = Array.from({ length: 29 }, (_, i) => (i + 2) / 10)

// Gestures and fit-relative zoom steps can leave a value between the presets.
function zoomOptions(zoom: unknown, presets: number[]): Choice[] {
  const label = (value: number) => Number((value * 100).toFixed(2)) + '%'
  const values = new Map(presets.map((value) => [label(value), value]))
  if (typeof zoom === 'number') values.set(label(zoom), zoom)
  return [...values].sort((a, b) => a[1] - b[1]).map(([text, value]) => [value, text])
}

// Only discover local voices when this row is actually shown.
function VoiceSetting({ value, change }: { value: string; change: (uri: string) => void }) {
  const { supported, voices } = useReadAloud(value, true)
  return <VoiceSelect label="EPUB 朗读语音" value={value} change={change} voices={voices} supported={supported} />
}

export function readingGroups(
  id: keyof typeof names,
  options: Record<string, unknown>,
  change: (patch: Record<string, unknown>) => void,
): Group[] {
  const label = (name: string) => names[id] + ' ' + name
  function select(name: string, key: string, choices: Choice[], hint?: string): Row {
    const current = key === 'flow' && options.flow === 'paged' ? options.layout : options[key]
    return {
      name, hint, keywords: choices.map(([, text]) => text).join(' '),
      control: (
        <AppSelect aria-label={label(name)} value={String(current ?? 'auto')} onChange={(e) => {
          const [value] = choices[e.currentTarget.selectedIndex]
          if (key === 'flow' && value !== 'scroll') change({ flow: 'paged', layout: value })
          else change({ [key]: value })
        }}>
          {choices.map(([value, text]) => (
            <option key={String(value ?? 'auto')} value={String(value ?? 'auto')}>{text}</option>
          ))}
        </AppSelect>
      ),
    }
  }
  function toggle(name: string, key: string, hint: string): Row {
    return { name, hint, control: <Toggle label={label(name)} value={!!options[key]} change={(v) => change({ [key]: v })} /> }
  }
  function spreadRows(): Row[] {
    const coverHint = id === 'epub'
      ? '仅用于画册。开启后封面单独显示，书中指定的左右页优先。'
      : '共 3 页及以上时，开启后从第 2、3 页开始配对，关闭后从第 1、2 页开始配对。'
    const cropHint = id === 'epub'
      ? '仅裁剪画册页面四周的白边，正文排版保持不变。'
      : id === 'pdf' ? '预览时裁去每页四周的白边，原文件保持不变。' : '双页阅读时裁去图片四周的白边，原图保持不变。'
    return [
      {
        name: '双页面间距',
        hint: id === 'epub' ? '适用于正文双栏和画册双页。设为 0 px 时左右紧贴显示。' : '设为 0 px 时，左右两页紧贴显示。',
        control: <Range label={label('双页面间距')} value={Number(options.gap)} min={0} max={maxSpreadGap}
          unit=" px" change={(gap) => change({ gap })} />,
      },
      toggle('封面独立显示', 'cover', coverHint),
      toggle('自动裁剪白边', 'crop', cropHint),
    ]
  }

  switch (id) {
    case 'image':
      return [{
        title: '图片显示',
        rows: [
          select('预览缩放', 'paneZoom', [
            ['auto', '自动（只缩小大图）'], ['fit', '适应窗口'], ...zoomOptions(options.paneZoom, imageZoom),
          ]),
          select('全屏缩放', 'screenZoom', [['fit', '适应窗口'], ...zoomOptions(options.screenZoom, imageZoom)]),
          select('旋转角度', 'rotation', rotations),
          toggle('双页阅读', 'spread', '在普通预览、放大预览和全屏中并排显示相邻图片。'),
          ...spreadRows(),
        ],
      }]
    case 'archive':
      return [{
        title: '漫画阅读',
        rows: [
          toggle('双页阅读', 'spread', '在压缩包内并排显示相邻图片。'),
          ...spreadRows(),
        ],
      }]
    case 'pdf':
      return [{
        title: 'PDF 阅读',
        rows: [
          select('页面布局', 'layout', layouts),
          ...spreadRows(),
          select('缩放方式', 'fit', [
            [undefined, '自动'], ['page', '适应整页'], ['width', '适应宽度'],
          ], '自动模式下，普通预览适应宽度，全屏适应整页。'),
          select('预览缩放', 'paneZoom', zoomOptions(options.paneZoom, pdfZoom)),
          select('全屏缩放', 'screenZoom', zoomOptions(options.screenZoom, pdfZoom)),
          select('旋转角度', 'rotation', rotations),
        ],
        note: '缩放比例以所选适应方式为基准。',
      }]
    case 'epub':
      return [{
        title: '阅读与排版',
        rows: [
          select('页面布局', 'flow', [['scroll', '连续滚动'], ...layouts]),
          ...(options.flow === 'scroll'
            ? [select('画册布局', 'layout', layouts, '固定版式画册始终按页显示。')]
            : []),
          ...spreadRows(),
          {
            name: '字号',
            control: <Range label="EPUB 字号" value={Number(options.size)} min={13} max={32} unit=" px"
              change={(size) => change({ size })} />,
          },
          toggle('衬线字体', 'serif', '关闭后使用无衬线字体。'),
          select('行距', 'spacing', [1.5, 1.8, 2.1].map((v) => [v, v + ' 倍行距'])),
          select('阅读背景', 'theme', [
            ['auto', '跟随应用'], ['paper', '白纸'], ['sepia', '暖纸'], ['night', '夜间'],
          ]),
        ],
      }, {
        title: '朗读',
        rows: [{
          name: '朗读语音', hint: '仅使用本机语音。自动选择时按正文语言匹配。',
          control: <VoiceSetting value={String(options.voiceURI ?? '')} change={(voiceURI) => change({ voiceURI })} />,
        }],
      }]
    case 'office':
      return [{
        title: '文档显示',
        rows: [select('文档缩放', 'zoom', [[null, '适应宽度'], ...zoomOptions(options.zoom, officeZoom)])],
      }]
    case 'psd':
      return [{
        title: '图像显示',
        rows: [toggle('原始尺寸', 'original', '关闭后自动适应窗口。')],
      }]
    case 'feed':
      return [{
        title: '图片显示',
        rows: [select('图片缩放', 'imageZoom', zoomOptions(options.imageZoom, imageZoom.filter((n) => n >= 1)),
          '100% 时图片适应窗口。')],
      }]
  }
}
