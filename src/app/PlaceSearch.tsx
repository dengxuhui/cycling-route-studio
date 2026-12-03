// 显式搜索，不在输入期间调用公共地点服务。
import {useEffect, useRef, useState} from 'react';
import {api, type Place} from './api';

export const PlaceSearch: React.FC<{
	id: string;
	city: string;
	value: Place | null;
	placeholder: string;
	lock: {code: string; name: string} | null; // 其他点已选定的城市：别的城市的候选不能选
	onSelect: (p: Place) => void;
	onKeyError: (msg: string) => void;
}> = ({id, city, value, placeholder, lock, onSelect, onKeyError}) => {
	const [q, setQ] = useState(value?.name ?? '');
	const [open, setOpen] = useState(false);
	const [items, setItems] = useState<Place[]>([]);
	const [active, setActive] = useState(0);
	const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
	const [msg, setMsg] = useState('');
	const request = useRef<AbortController | null>(null);

	useEffect(() => {
		setQ(value?.name ?? '');
	}, [value?.id, value?.name]);

	useEffect(() => () => request.current?.abort(), []);
	const search = async () => {
		const text = q.trim();
		if (!text || status === 'loading') return;
		request.current?.abort();
		const ctl = new AbortController();
		request.current = ctl;
		setOpen(true); setItems([]); setStatus('loading'); setMsg('正在搜索…');
		try {
			const places = await api.search(text, city, ctl.signal);
			if (ctl.signal.aborted) return;
			setItems(places.slice(0,8)); setActive(0); setStatus('idle');
			setMsg(places.length ? '' : '未找到地点。请加上城市/区县名，或输入 WGS84 经度,纬度。');
		} catch (e) {
			if (ctl.signal.aborted) return;
			const m = e instanceof Error ? e.message : String(e);
			setStatus('error'); setMsg(m);
			if (m.includes('Key 类型') || m.includes('Key 不正确')) onKeyError(m);
		}
	};

	const blocked = (p: Place) => Boolean(lock && p.cityCode && p.cityCode !== lock.code);
	const pick = (p: Place) => {
		if (blocked(p)) return;
		onSelect(p);
		setQ(p.name);
		setOpen(false);
	};

	const onKey = (e: React.KeyboardEvent) => {
		if (e.key === 'Enter' && (!open || items.length === 0)) { e.preventDefault(); void search(); return; }
		if (!open || items.length === 0) return;
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			setActive((a) => (a + 1) % items.length);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			setActive((a) => (a - 1 + items.length) % items.length);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			pick(items[active]);
		} else if (e.key === 'Escape') {
			setOpen(false);
		}
	};

	const unpicked = q.trim() !== '' && q !== value?.name;

	return (
		<div className="search">
			<input
				id={id}
				value={q}
				placeholder={placeholder}
				autoComplete="off"
				spellCheck={false}
				role="combobox"
				aria-expanded={open}
				aria-controls={`${id}-list`}
				onChange={(e) => {
					request.current?.abort();
					setStatus('idle'); setItems([]); setMsg('');
					setQ(e.target.value);
					setOpen(true);
				}}
				onFocus={() => items.length && setOpen(true)}
				onBlur={() => setTimeout(() => setOpen(false), 120)}
				onKeyDown={onKey}
				className={unpicked ? 'unpicked' : value ? 'picked' : ''}
			/>
			<button type="button" className="btn ghost small place-search-button" disabled={!q.trim() || status === 'loading'} onMouseDown={e=>e.preventDefault()} onClick={()=>void search()}>搜索</button>
			{status === 'loading' ? <span className="search-spin" aria-hidden /> : null}
			{open && (items.length > 0 || msg) ? (
				<ul className="search-list" id={`${id}-list`} role="listbox">
					{items.map((p, i) => {
						const off = blocked(p);
						return (
							<li
								key={p.id}
								role="option"
								aria-selected={i === active}
								aria-disabled={off}
								className={`${i === active ? 'active' : ''} ${off ? 'off' : ''}`}
								onMouseDown={(e) => {
									e.preventDefault();
									pick(p);
								}}
								onMouseEnter={() => setActive(i)}
							>
								<b>{p.name}</b>
								<span>{off ? `不在${lock!.name}，路线点需要在同一个城市` : [p.district, p.address].filter(Boolean).join(' · ')}</span>
							</li>
						);
					})}
					{items.length === 0 && msg ? <li className="search-msg">{msg}</li> : null}
				</ul>
			) : null}
			{unpicked && !open ? <div className="hint warn">输入地名后点击搜索或回车，再选候选地点</div> : null}
		</div>
	);
};
