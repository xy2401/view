import { useState } from 'react'
import { Globe, X } from 'lucide-react'
import { normalizeRemoteUrl, type Place } from '../sources'
import { siteAddress } from '../sources/sites'
import { Modal } from './Modal'

export function AddLocation({
  onClose,
  onSave,
  initialAddress = '',
}: {
  onClose: () => void
  onSave: (p: Place) => void
  initialAddress?: string
}) {
  const [kind, setKind] = useState<'autoindex' | 'webdav' | 'site'>('autoindex')
  const [name, setName] = useState('')
  const [address, setAddress] = useState(initialAddress)
  const [error, setError] = useState('')
  return (
    <Modal label="添加位置" onClose={onClose}>
      <div className="dialog-heading">
        <Globe size={21} />
        <h2>添加位置</h2>
        <button className="icon-btn" onClick={onClose} aria-label="关闭">
          <X />
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          try {
            const site = kind === 'webdav' ? undefined : siteAddress(address.trim())
            if (!site && kind === 'site')
              throw new Error('请输入 site.json、subject_top.json 或 libr.2401.xyz 首页地址。')
            const url = site || normalizeRemoteUrl(address.trim())
            onSave({ name: name.trim() || new URL(url).hostname, url, kind: site ? 'site' : kind })
          } catch (err) {
            setError(err instanceof Error ? err.message : '地址无效')
          }
        }}
      >
        <label className="field">
          协议
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="autoindex">HTTP autoindex</option>
            <option value="webdav">WebDAV</option>
            <option value="site">虚拟书架 · site.json / libr</option>
          </select>
        </label>
        <label className="field">
          目录地址
          <input
            autoFocus
            type="url"
            placeholder={kind === 'site' ? 'https://libr.2401.xyz/' : 'https://example.com/photos/'}
            required
            value={address}
            aria-describedby={kind === 'webdav' ? 'dav-login-hint' : undefined}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        {kind === 'webdav' && (
          <p className="field-hint" id="dav-login-hint">
            需要密码的目录会在打开时提示登录。
          </p>
        )}
        <label className="field">
          显示名称（可选）
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="照片" />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary">添加位置</button>
        </div>
      </form>
    </Modal>
  )
}
