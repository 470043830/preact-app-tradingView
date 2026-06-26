import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
	AreaSeries,
	BarSeries,
	BaselineSeries,
	CandlestickSeries,
	ColorType,
	createChart,
	HistogramSeries,
	LineSeries,
	LineStyle,
} from 'lightweight-charts';
import type {
	AreaData,
	BarData,
	BaselineData,
	CandlestickData,
	HistogramData,
	IChartApi,
	ISeriesApi,
	LineData,
	Time,
	UTCTimestamp,
	WhitespaceData,
} from 'lightweight-charts';

type AreaDataPoint = AreaData<Time>;
type FutureSeriesDataPoint = LineData<Time> | WhitespaceData<Time>;

type ChartColors = {
	backgroundColor?: string;
	lineColor?: string;
	textColor?: string;
	areaTopColor?: string;
	areaBottomColor?: string;
};

type ChartComponentProps = {
	data: AreaDataPoint[];
	colors?: ChartColors;
	pointIntervalSeconds?: LivePointInterval;
	showAreaFill?: boolean;
	showAttributionLogo?: boolean;
};

type ExampleSeriesKind = 'Line' | 'Area' | 'Baseline' | 'Candlestick' | 'Bar' | 'Histogram';

type ExampleChartProps = {
	kind: ExampleSeriesKind;
	title: string;
	description: string;
};

type PriceIndicatorKind = 'MA' | 'BOLL' | 'EMA' | 'BBI';
type VolumeIndicatorKind = 'VOL' | 'MACD' | 'KDJ';
type LivePointInterval = 1 | 5 | 10 | 60 | 86400 | 604800 | 2592000;

const MIN_UPDATES_PER_SECOND = 5;
const MAX_UPDATES_PER_SECOND = 8;
const VISIBLE_BARS = 300;
const MIN_VISIBLE_BARS = 60;
const MAX_VISIBLE_BARS = 720;
const RIGHT_OFFSET_BARS = 36;
const FUTURE_TIME_SECONDS = 60;
const MANUAL_CONTROL_HOLD_MS = 2000;
const MAX_DATA_POINTS = 2000;
const livePointIntervalOptions: Array<{ label: string; seconds: LivePointInterval }> = [
	{ label: '1s', seconds: 1 },
	{ label: '5s', seconds: 5 },
	{ label: '10s', seconds: 10 },
	{ label: '1m', seconds: 60 },
	{ label: '1d', seconds: 86400 },
	{ label: '1w', seconds: 604800 },
	{ label: '1M', seconds: 2592000 },
];

export function ChartComponent({
	data,
	pointIntervalSeconds = 1,
	showAreaFill = true,
	showAttributionLogo = true,
	colors: {
		backgroundColor = 'white',
		lineColor = '#2962ff',
		textColor = 'black',
		areaTopColor = '#2962ff',
		areaBottomColor = 'rgba(41, 98, 255, 0.28)',
	} = {},
}: ChartComponentProps) {
	const chartContainerRef = useRef<HTMLDivElement>(null);
	const chartMountRef = useRef<HTMLDivElement>(null);
	const chartRef = useRef<IChartApi | null>(null);
	const seriesRef = useRef<ISeriesApi<'Area', Time> | null>(null);
	const futureSeriesRef = useRef<ISeriesApi<'Line', Time> | null>(null);
	const previousDataLengthRef = useRef(0);
	const latestPointRef = useRef({
		logicalIndex: Math.max(0, data.length - 1),
		time: getPointTime(data[data.length - 1]),
	});
	const latestValueRef = useRef(data[data.length - 1]?.value ?? 0);
	const previousLatestTimeRef = useRef(getPointTime(data[data.length - 1]));
	const scrollFrameRef = useRef<number | null>(null);
	const visibleBarsRef = useRef(VISIBLE_BARS);
	const rightOffsetBarsRef = useRef(RIGHT_OFFSET_BARS);
	const manualControlUntilRef = useRef(0);
	const rangeSyncFrameRef = useRef<number | null>(null);

	useLayoutEffect(() => {
		if (!chartContainerRef.current || !chartMountRef.current) {
			return;
		}

		const chart = createChart(chartMountRef.current, {
			layout: {
				attributionLogo: showAttributionLogo,
				background: { type: ColorType.Solid, color: backgroundColor },
				textColor,
			},
			autoSize: true,
			height: 300,
			grid: {
				vertLines: { color: '#d2d8df' },
				horzLines: { color: '#d2d8df' },
			},
			rightPriceScale: {
				borderColor: '#22283d',
			},
			timeScale: {
				borderColor: '#22283d',
				timeVisible: true,
				secondsVisible: true,
				rightOffset: RIGHT_OFFSET_BARS,
				tickMarkFormatter: (time) => formatTimeTick(time, pointIntervalSeconds),
			},
		});

		const newSeries = chart.addSeries(AreaSeries, {
			lineColor,
			topColor: showAreaFill ? areaTopColor : 'rgba(41, 98, 255, 0)',
			bottomColor: showAreaFill ? areaBottomColor : 'rgba(41, 98, 255, 0)',
			lineWidth: 3,
			priceLineVisible: false,
			lastValueVisible: true,
		});
		newSeries.setData(data);
		chartRef.current = chart;
		seriesRef.current = newSeries;
		futureSeriesRef.current = createFutureTimeSeries(chart, data, pointIntervalSeconds);
		previousDataLengthRef.current = data.length;
		previousLatestTimeRef.current = getPointTime(data[data.length - 1]);
		latestPointRef.current = {
			logicalIndex: Math.max(0, data.length - 1),
			time: previousLatestTimeRef.current,
		};
		latestValueRef.current = data[data.length - 1]?.value ?? latestValueRef.current;
		chart.timeScale().setVisibleLogicalRange(
			getTargetLogicalRange(latestPointRef.current.logicalIndex, visibleBarsRef.current, rightOffsetBarsRef.current)
		);
		startContinuousScroll(
			chart,
			latestPointRef,
			latestValueRef,
			visibleBarsRef,
			rightOffsetBarsRef,
			manualControlUntilRef,
			pointIntervalSeconds,
			newSeries,
			chartContainerRef.current,
			scrollFrameRef
		);

		const handleResize = () => {
			if (!chartMountRef.current) {
				return;
			}

			chart.applyOptions({ width: chartMountRef.current.clientWidth });
		};

		const handleWheel = (event: WheelEvent) => {
			event.preventDefault();
			pauseAutoFollow(manualControlUntilRef);

			const zoomFactor = Math.exp(event.deltaY * 0.001);
			visibleBarsRef.current = clamp(
				visibleBarsRef.current * zoomFactor,
				MIN_VISIBLE_BARS,
				MAX_VISIBLE_BARS
			);
			scheduleRangeRefsSync(chart, latestPointRef, visibleBarsRef, rightOffsetBarsRef, rangeSyncFrameRef);
		};
		const handlePointerInteraction = (event: PointerEvent) => {
			if (event.type === 'pointermove' && event.buttons === 0) {
				return;
			}

			pauseAutoFollow(manualControlUntilRef);
			scheduleRangeRefsSync(chart, latestPointRef, visibleBarsRef, rightOffsetBarsRef, rangeSyncFrameRef);
		};

		window.addEventListener('resize', handleResize);
		chartContainerRef.current.addEventListener('wheel', handleWheel, { passive: false });
		chartContainerRef.current.addEventListener('pointerdown', handlePointerInteraction);
		chartContainerRef.current.addEventListener('pointermove', handlePointerInteraction);

		return () => {
			window.removeEventListener('resize', handleResize);
			chartContainerRef.current?.removeEventListener('wheel', handleWheel);
			chartContainerRef.current?.removeEventListener('pointerdown', handlePointerInteraction);
			chartContainerRef.current?.removeEventListener('pointermove', handlePointerInteraction);
			if (scrollFrameRef.current !== null) {
				window.cancelAnimationFrame(scrollFrameRef.current);
			}
			if (rangeSyncFrameRef.current !== null) {
				window.cancelAnimationFrame(rangeSyncFrameRef.current);
			}
			chart.remove();
			chartRef.current = null;
			seriesRef.current = null;
			futureSeriesRef.current = null;
			previousDataLengthRef.current = 0;
			latestPointRef.current = {
				logicalIndex: 0,
				time: Math.floor(Date.now() / 1000),
			};
			latestValueRef.current = 0;
			previousLatestTimeRef.current = latestPointRef.current.time;
			rightOffsetBarsRef.current = RIGHT_OFFSET_BARS;
			scrollFrameRef.current = null;
			rangeSyncFrameRef.current = null;
		};
	}, [backgroundColor, lineColor, textColor, areaTopColor, areaBottomColor, pointIntervalSeconds]);

	useLayoutEffect(() => {
		chartRef.current?.applyOptions({
			layout: {
				attributionLogo: showAttributionLogo,
				background: { type: ColorType.Solid, color: backgroundColor },
				textColor,
			},
		});
	}, [backgroundColor, showAttributionLogo, textColor]);

	useLayoutEffect(() => {
		seriesRef.current?.applyOptions({
			topColor: showAreaFill ? areaTopColor : 'rgba(41, 98, 255, 0)',
			bottomColor: showAreaFill ? areaBottomColor : 'rgba(41, 98, 255, 0)',
		});
	}, [areaBottomColor, areaTopColor, showAreaFill]);

	useLayoutEffect(() => {
		const chart = chartRef.current;
		const series = seriesRef.current;
		const chartContainer = chartContainerRef.current;

		if (!chart || !series || !chartContainer || data.length === 0) {
			return;
		}

		const latestTime = getPointTime(data[data.length - 1]);
		const previousDataLength = previousDataLengthRef.current;
		const previousLatestTime = previousLatestTimeRef.current;
		const hasNewTimePoint = latestTime > previousLatestTime;

		if (hasNewTimePoint) {
			latestPointRef.current = {
				logicalIndex:
					data.length > previousDataLength
						? latestPointRef.current.logicalIndex + 1
						: Math.max(0, data.length - 1),
				time: latestTime,
			};
		} else {
			latestPointRef.current = {
				...latestPointRef.current,
				time: latestTime,
			};
		}
		latestValueRef.current = data[data.length - 1].value;

		if (data.length === previousDataLength && latestTime === previousLatestTime) {
			series.update(data[data.length - 1]);
		} else {
			series.setData(data);
			futureSeriesRef.current = replaceFutureTimeSeries(
				chart,
				futureSeriesRef.current,
				data,
				pointIntervalSeconds
			);
			latestPointRef.current = {
				logicalIndex: Math.max(0, data.length - 1),
				time: latestTime,
			};
			chart.timeScale().setVisibleLogicalRange(
				getTargetLogicalRange(
					latestPointRef.current.logicalIndex,
					visibleBarsRef.current,
					rightOffsetBarsRef.current
				)
			);
			startContinuousScroll(
				chart,
				latestPointRef,
				latestValueRef,
				visibleBarsRef,
				rightOffsetBarsRef,
				manualControlUntilRef,
				pointIntervalSeconds,
				series,
				chartContainer,
				scrollFrameRef
			);
		}

		previousDataLengthRef.current = data.length;
		previousLatestTimeRef.current = latestTime;
	}, [data, pointIntervalSeconds]);

	return (
		<div class="chart-container" ref={chartContainerRef}>
			<div class="chart-mount" ref={chartMountRef} />
			<div class="current-price-line-left" />
			<div class="current-price-line-right" />
			<div class="current-time-marker" />
			<div class="current-price-dot" />
		</div>
	);
}

function SeriesExampleChart({ kind, title, description }: ExampleChartProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [activeIndicator, setActiveIndicator] = useState<PriceIndicatorKind>('MA');
	const [activeVolumeIndicator, setActiveVolumeIndicator] = useState<VolumeIndicatorKind>('VOL');
	const chartIndicator = kind === 'Candlestick' ? activeIndicator : 'MA';
	const chartVolumeIndicator = kind === 'Histogram' ? activeVolumeIndicator : 'VOL';

	useLayoutEffect(() => {
		if (!containerRef.current) {
			return;
		}

		const chart = createChart(containerRef.current, {
			autoSize: true,
			height: 210,
			layout: {
				attributionLogo: false,
				background: { type: ColorType.Solid, color: '#ffffff' },
				textColor: '#1f2937',
			},
			grid: {
				vertLines: { color: '#edf1f7' },
				horzLines: { color: '#edf1f7' },
			},
			rightPriceScale: {
				borderColor: '#d8e0eb',
			},
			timeScale: {
				borderColor: '#d8e0eb',
				timeVisible: true,
			},
		});

		addExampleSeries(chart, kind, chartIndicator, chartVolumeIndicator);
		chart.timeScale().fitContent();

		return () => {
			chart.remove();
		};
	}, [chartIndicator, chartVolumeIndicator, kind]);

	return (
		<article class={kind === 'Candlestick' || kind === 'Histogram' ? 'example-card example-card-wide' : 'example-card'}>
			<div class="example-card-header">
				<h3>{title}</h3>
				<p>{description}</p>
				{kind === 'Candlestick' && (
					<>
						<div class="indicator-tabs" aria-label="Candlestick indicator selector">
							{priceIndicatorTabs.map((indicator) => (
								<button
									key={indicator}
									type="button"
									class={indicator === activeIndicator ? 'indicator-tab indicator-tab-active' : 'indicator-tab'}
									onClick={() => setActiveIndicator(indicator)}
								>
									{indicator}
								</button>
							))}
						</div>
						<div class="indicator-legend" aria-label="Candlestick indicators">
							{getCandlestickIndicatorLegend(activeIndicator).map((item) => (
								<span
									key={item.label}
									class={!item.color ? 'indicator-legend-title' : undefined}
									style={item.color ? { '--legend-color': item.color } : undefined}
								>
									{item.label}
								</span>
							))}
						</div>
					</>
				)}
				{kind === 'Histogram' && (
					<>
						<div class="indicator-tabs" aria-label="Volume indicator selector">
							{volumeIndicatorTabs.map((indicator) => (
								<button
									key={indicator}
									type="button"
									class={indicator === activeVolumeIndicator ? 'indicator-tab indicator-tab-active' : 'indicator-tab'}
									onClick={() => setActiveVolumeIndicator(indicator)}
								>
									{indicator}
								</button>
							))}
						</div>
						<div class="indicator-legend" aria-label="Volume indicators">
							{getVolumeIndicatorLegend(activeVolumeIndicator).map((item) => (
								<span
									key={item.label}
									class={!item.color ? 'indicator-legend-title' : undefined}
									style={item.color ? { '--legend-color': item.color } : undefined}
								>
									{item.label}
								</span>
							))}
						</div>
					</>
				)}
			</div>
			<div class="example-chart" ref={containerRef} />
		</article>
	);
}

const priceIndicatorTabs: PriceIndicatorKind[] = ['MA', 'BOLL', 'EMA', 'BBI'];
const volumeIndicatorTabs: VolumeIndicatorKind[] = ['VOL', 'MACD', 'KDJ'];

const initialData: AreaDataPoint[] = [
	{ time: '2018-12-22', value: 32.51 },
	{ time: '2018-12-23', value: 31.11 },
	{ time: '2018-12-24', value: 27.02 },
	{ time: '2018-12-25', value: 27.32 },
	{ time: '2018-12-26', value: 25.17 },
	{ time: '2018-12-27', value: 28.89 },
	{ time: '2018-12-28', value: 25.46 },
	{ time: '2018-12-29', value: 23.92 },
	{ time: '2018-12-30', value: 22.68 },
	{ time: '2018-12-31', value: 22.67 },
];

type AnimationFrameRef = {
	current: number | null;
};

type LatestPointRef = {
	current: {
		logicalIndex: number;
		time: number;
	};
};

type LatestValueRef = {
	current: number;
};

type VisibleBarsRef = {
	current: number;
};

type RightOffsetBarsRef = {
	current: number;
};

type ManualControlUntilRef = {
	current: number;
};

export function App(props: Partial<ChartComponentProps>) {
	const [pointIntervalSeconds, setPointIntervalSeconds] = useState<LivePointInterval>(props.pointIntervalSeconds ?? 1);
	const liveInitialData = useMemo(
		() => createLiveInitialData(pointIntervalSeconds),
		[pointIntervalSeconds]
	);
	const [data, setData] = useState<AreaDataPoint[]>(props.data ?? liveInitialData);
	const [showAreaFill, setShowAreaFill] = useState(true);
	const [showAttributionLogo, setShowAttributionLogo] = useState(true);

	useEffect(() => {
		if (props.data) {
			return;
		}

		setData(createLiveInitialData(pointIntervalSeconds));
	}, [pointIntervalSeconds, props.data]);

	useEffect(() => {
		if (props.data) {
			return;
		}

		let timeoutIds: number[] = [];
		let stopped = false;

		const setTrackedTimeout = (callback: () => void, delay: number) => {
			const timeoutId = window.setTimeout(() => {
				timeoutIds = timeoutIds.filter((id) => id !== timeoutId);
				if (stopped) {
					return;
				}
				callback();
			}, delay);
			timeoutIds.push(timeoutId);
		};

		const updateCurrentPoint = (pointTime = getIntervalPointTime(Date.now(), pointIntervalSeconds)) => {
			setData((currentData) => {
				const lastPoint = currentData[currentData.length - 1];
				const lastTime =
					typeof lastPoint.time === 'number'
						? lastPoint.time
						: (Math.floor(Date.now() / 1000) as UTCTimestamp);
				const nextValue = createNextValue(lastPoint.value);

				if (pointTime <= lastTime) {
					return [
						...currentData.slice(0, -1),
						{ ...lastPoint, value: nextValue },
					];
				}

				return [...currentData, { time: pointTime, value: nextValue }].slice(-MAX_DATA_POINTS);
			});
		};

		const scheduleSecond = (secondStart: number) => {
			if (stopped) {
				return;
			}

			const now = Date.now();
			const pointTime = getIntervalPointTime(secondStart, pointIntervalSeconds);
			const updatesCount = getRandomInt(MIN_UPDATES_PER_SECOND, MAX_UPDATES_PER_SECOND);
			const updateOffsets = createRandomUpdateOffsets(updatesCount - 1);
			const offsets = [0, ...updateOffsets];

			offsets.forEach((offset) => {
				const updateTime = secondStart + offset;
				const isSecondStartUpdate = offset === 0;

				if (updateTime >= now || isSecondStartUpdate) {
					setTrackedTimeout(() => updateCurrentPoint(pointTime), Math.max(0, updateTime - now));
				}
			});

			setTrackedTimeout(() => scheduleSecond(secondStart + 1000), Math.max(0, secondStart + 1000 - now));
		};

		scheduleSecond(Math.floor(Date.now() / 1000) * 1000);

		return () => {
			stopped = true;
			timeoutIds.forEach((timeoutId) => window.clearTimeout(timeoutId));
		};
	}, [pointIntervalSeconds, props.data]);

	return (
		<main class="app-shell">
			<header class="app-header">
				<h1>TradingView Area Chart</h1>
				<div class="chart-controls" aria-label="Chart display controls">
					<label class="toggle-control">
						<input
							type="checkbox"
							checked={showAttributionLogo}
							onChange={(event) => setShowAttributionLogo(event.currentTarget.checked)}
						/>
						<span>Logo</span>
					</label>
					<label class="toggle-control">
						<input
							type="checkbox"
							checked={showAreaFill}
							onChange={(event) => setShowAreaFill(event.currentTarget.checked)}
						/>
						<span>阴影</span>
					</label>
					<div class="timeframe-tabs" aria-label="Realtime point interval">
						{livePointIntervalOptions.map((option) => (
							<button
								key={option.seconds}
								type="button"
								class={option.seconds === pointIntervalSeconds ? 'timeframe-tab timeframe-tab-active' : 'timeframe-tab'}
								onClick={() => setPointIntervalSeconds(option.seconds)}
							>
								{option.label}
							</button>
						))}
					</div>
				</div>
			</header>
			<section class="chart-panel">
				<ChartComponent
					{...props}
					data={data.length > 0 ? data : initialData}
					pointIntervalSeconds={pointIntervalSeconds}
					showAreaFill={showAreaFill}
					showAttributionLogo={showAttributionLogo}
				/>
			</section>
			<section class="examples-section" aria-labelledby="examples-title">
				<div class="examples-heading">
					<h2 id="examples-title">走势图示例</h2>
				</div>
				<div class="examples-grid">
					{seriesExamples.map((example) => (
						<SeriesExampleChart
							key={example.kind}
							kind={example.kind}
							title={example.title}
							description={example.description}
						/>
					))}
				</div>
			</section>
		</main>
	);
}

const seriesExamples: ExampleChartProps[] = [
	{
		kind: 'Line',
		title: 'Line 折线图',
		description: '适合简洁的分时价格走势。',
	},
	{
		kind: 'Area',
		title: 'Area 面积图',
		description: '价格线下方带渐变填充。',
	},
	{
		kind: 'Baseline',
		title: 'Baseline 基准线图',
		description: '高于和低于基准值使用不同颜色。',
	},
	{
		kind: 'Bar',
		title: 'Bar OHLC 图',
		description: '用美国线方式展示开高低收。',
	},
	{
		kind: 'Candlestick',
		title: 'Candlestick K 线图',
		description: '展示 open、high、low、close。',
	},
	{
		kind: 'Histogram',
		title: 'Histogram 柱状图',
		description: '常用于成交量或指标柱。',
	},
];

const exampleLineData: LineData<Time>[] = [
	{ time: '2024-01-01', value: 101.2 },
	{ time: '2024-01-02', value: 102.4 },
	{ time: '2024-01-03', value: 101.9 },
	{ time: '2024-01-04', value: 104.1 },
	{ time: '2024-01-05', value: 105.6 },
	{ time: '2024-01-06', value: 104.8 },
	{ time: '2024-01-07', value: 107.3 },
	{ time: '2024-01-08', value: 108.1 },
	{ time: '2024-01-09', value: 106.5 },
	{ time: '2024-01-10', value: 109.4 },
	{ time: '2024-01-11', value: 111.2 },
	{ time: '2024-01-12', value: 110.5 },
];

const exampleAreaData: AreaData<Time>[] = exampleLineData.map((point) => ({
	time: point.time,
	value: point.value,
}));

const exampleBaselineData: BaselineData<Time>[] = [
	{ time: '2024-01-01', value: 98.4 },
	{ time: '2024-01-02', value: 99.7 },
	{ time: '2024-01-03', value: 101.3 },
	{ time: '2024-01-04', value: 103.1 },
	{ time: '2024-01-05', value: 102.2 },
	{ time: '2024-01-06', value: 99.4 },
	{ time: '2024-01-07', value: 97.8 },
	{ time: '2024-01-08', value: 100.2 },
	{ time: '2024-01-09', value: 102.9 },
	{ time: '2024-01-10', value: 104.1 },
	{ time: '2024-01-11', value: 101.8 },
	{ time: '2024-01-12', value: 99.5 },
];

const exampleOhlcSeedData: Array<CandlestickData<Time> & BarData<Time>> = [
	{ time: '2024-01-01', open: 100.2, high: 103.1, low: 99.8, close: 102.4 },
	{ time: '2024-01-02', open: 102.4, high: 104.6, low: 101.7, close: 103.8 },
	{ time: '2024-01-03', open: 103.8, high: 104.2, low: 100.9, close: 101.4 },
	{ time: '2024-01-04', open: 101.4, high: 105.3, low: 101.1, close: 104.9 },
	{ time: '2024-01-05', open: 104.9, high: 107.2, low: 103.8, close: 106.6 },
	{ time: '2024-01-06', open: 106.6, high: 107.1, low: 104.2, close: 105.1 },
	{ time: '2024-01-07', open: 105.1, high: 109.5, low: 104.8, close: 108.7 },
	{ time: '2024-01-08', open: 108.7, high: 110.1, low: 107.4, close: 109.6 },
	{ time: '2024-01-09', open: 109.6, high: 110.0, low: 106.2, close: 107.1 },
	{ time: '2024-01-10', open: 107.1, high: 111.3, low: 106.9, close: 110.8 },
	{ time: '2024-01-11', open: 110.8, high: 113.4, low: 110.1, close: 112.5 },
	{ time: '2024-01-12', open: 112.5, high: 113.0, low: 109.8, close: 110.4 },
	{ time: '2024-01-13', open: 110.4, high: 114.1, low: 109.7, close: 113.6 },
	{ time: '2024-01-14', open: 113.6, high: 116.5, low: 112.8, close: 115.9 },
	{ time: '2024-01-15', open: 115.9, high: 117.0, low: 113.6, close: 114.2 },
	{ time: '2024-01-16', open: 114.2, high: 118.2, low: 113.9, close: 117.4 },
	{ time: '2024-01-17', open: 117.4, high: 119.0, low: 115.8, close: 116.2 },
	{ time: '2024-01-18', open: 116.2, high: 120.4, low: 115.6, close: 119.7 },
	{ time: '2024-01-19', open: 119.7, high: 121.1, low: 118.0, close: 118.9 },
	{ time: '2024-01-20', open: 118.9, high: 122.8, low: 118.5, close: 121.9 },
	{ time: '2024-01-21', open: 121.9, high: 123.2, low: 120.6, close: 122.4 },
	{ time: '2024-01-22', open: 122.4, high: 124.8, low: 121.2, close: 123.7 },
	{ time: '2024-01-23', open: 123.7, high: 124.1, low: 119.9, close: 120.8 },
	{ time: '2024-01-24', open: 120.8, high: 123.5, low: 119.4, close: 122.6 },
];

const exampleVolumeSeedData = [
	{ time: '2024-01-01', value: 7600, color: '#94a3b8' },
	{ time: '2024-01-02', value: 9300, color: '#16a34a' },
	{ time: '2024-01-03', value: 12100, color: '#dc2626' },
	{ time: '2024-01-04', value: 8700, color: '#16a34a' },
	{ time: '2024-01-05', value: 14300, color: '#16a34a' },
	{ time: '2024-01-06', value: 9900, color: '#dc2626' },
	{ time: '2024-01-07', value: 15600, color: '#16a34a' },
	{ time: '2024-01-08', value: 11200, color: '#16a34a' },
	{ time: '2024-01-09', value: 13500, color: '#dc2626' },
	{ time: '2024-01-10', value: 12800, color: '#16a34a' },
	{ time: '2024-01-11', value: 16200, color: '#16a34a' },
	{ time: '2024-01-12', value: 11800, color: '#dc2626' },
	{ time: '2024-01-13', value: 14700, color: '#16a34a' },
	{ time: '2024-01-14', value: 17400, color: '#16a34a' },
	{ time: '2024-01-15', value: 13200, color: '#dc2626' },
	{ time: '2024-01-16', value: 18100, color: '#16a34a' },
	{ time: '2024-01-17', value: 12500, color: '#dc2626' },
	{ time: '2024-01-18', value: 19600, color: '#16a34a' },
	{ time: '2024-01-19', value: 14100, color: '#dc2626' },
	{ time: '2024-01-20', value: 20800, color: '#16a34a' },
	{ time: '2024-01-21', value: 16800, color: '#16a34a' },
	{ time: '2024-01-22', value: 21300, color: '#16a34a' },
	{ time: '2024-01-23', value: 18900, color: '#dc2626' },
	{ time: '2024-01-24', value: 15400, color: '#16a34a' },
];

const exampleOhlcData = createExtendedOhlcData(exampleOhlcSeedData, 90);
const exampleHistogramData = createExtendedVolumeData(exampleVolumeSeedData, exampleOhlcData);

const candlestickIndicatorLegends: Record<PriceIndicatorKind, Array<{ label: string; color?: string }>> = {
	MA: [
		{ label: 'MA(5,10,30,60)' },
		{ label: 'MA5', color: '#ff9800' },
		{ label: 'MA10', color: '#8b5cf6' },
		{ label: 'MA30', color: '#2196f3' },
		{ label: 'MA60', color: '#e91e63' },
	],
	BOLL: [
		{ label: 'BOLL(20,2)' },
		{ label: 'MID', color: '#ff9800' },
		{ label: 'UPPER', color: '#8b5cf6' },
		{ label: 'LOWER', color: '#2196f3' },
	],
	EMA: [
		{ label: 'EMA(12,26)' },
		{ label: 'EMA12', color: '#ff9800' },
		{ label: 'EMA26', color: '#8b5cf6' },
	],
	BBI: [
		{ label: 'BBI(3,6,12,24)' },
		{ label: 'BBI', color: '#ff9800' },
	],
};

const volumeIndicatorLegends: Record<VolumeIndicatorKind, Array<{ label: string; color?: string }>> = {
	VOL: [
		{ label: 'VOL(5,10,20)' },
		{ label: 'MA5', color: '#ff9800' },
		{ label: 'MA10', color: '#8b5cf6' },
		{ label: 'MA20', color: '#2196f3' },
	],
	MACD: [
		{ label: 'MACD(12,26,9)' },
		{ label: 'DIF', color: '#ff9800' },
		{ label: 'DEA', color: '#8b5cf6' },
		{ label: 'HIST', color: '#64748b' },
	],
	KDJ: [
		{ label: 'KDJ(9,3,3)' },
		{ label: 'K', color: '#ff9800' },
		{ label: 'D', color: '#8b5cf6' },
		{ label: 'J', color: '#2196f3' },
	],
};

function createLiveInitialData(pointIntervalSeconds: LivePointInterval): AreaDataPoint[] {
	const now = getIntervalPointTime(Date.now(), pointIntervalSeconds);
	let value = 28;

	return Array.from({ length: VISIBLE_BARS }, (_, index) => {
		value = createNextValue(value);

		return {
			time: (now - (VISIBLE_BARS - 1 - index) * pointIntervalSeconds) as UTCTimestamp,
			value,
		};
	});
}

function getIntervalPointTime(timestampMs: number, pointIntervalSeconds: LivePointInterval) {
	const timestampSeconds = Math.floor(timestampMs / 1000);

	return (Math.floor(timestampSeconds / pointIntervalSeconds) * pointIntervalSeconds) as UTCTimestamp;
}

function createFutureTimeData(data: AreaDataPoint[], pointIntervalSeconds: LivePointInterval): FutureSeriesDataPoint[] {
	const lastPoint = data[data.length - 1];

	if (!lastPoint || typeof lastPoint.time !== 'number') {
		return [];
	}

	const futurePointsCount = Math.max(RIGHT_OFFSET_BARS, Math.ceil(FUTURE_TIME_SECONDS / pointIntervalSeconds));
	const futurePoints = Array.from({ length: futurePointsCount }, (_, index) => ({
		time: (lastPoint.time as number + (index + 1) * pointIntervalSeconds) as UTCTimestamp,
	}));

	return [
		{ time: lastPoint.time, value: lastPoint.value },
		...futurePoints,
	];
}

function createFutureTimeSeries(
	chart: IChartApi,
	data: AreaDataPoint[],
	pointIntervalSeconds: LivePointInterval
) {
	const futureSeries = chart.addSeries(LineSeries, {
		color: 'rgba(0, 0, 0, 0)',
		lineVisible: false,
		priceScaleId: 'future-time-scale',
		priceLineVisible: false,
		lastValueVisible: false,
		crosshairMarkerVisible: false,
	});
	chart.priceScale('future-time-scale').applyOptions({
		visible: false,
	});
	futureSeries.setData(createFutureTimeData(data, pointIntervalSeconds));

	return futureSeries;
}

function replaceFutureTimeSeries(
	chart: IChartApi,
	currentSeries: ISeriesApi<'Line', Time> | null,
	data: AreaDataPoint[],
	pointIntervalSeconds: LivePointInterval
) {
	if (currentSeries) {
		chart.removeSeries(currentSeries);
	}

	return createFutureTimeSeries(chart, data, pointIntervalSeconds);
}

function getTargetLogicalRange(latestLogicalIndex: number, visibleBars = VISIBLE_BARS, rightOffsetBars = RIGHT_OFFSET_BARS) {
	const to = latestLogicalIndex + rightOffsetBars;
	const from = Math.max(0, to - visibleBars);

	return { from, to };
}

function addExampleSeries(
	chart: IChartApi,
	kind: ExampleSeriesKind,
	indicator: PriceIndicatorKind = 'MA',
	volumeIndicator: VolumeIndicatorKind = 'VOL'
) {
	if (kind === 'Line') {
		const series = chart.addSeries(LineSeries, {
			color: '#2563eb',
			lineWidth: 2,
		});
		series.setData(exampleLineData);
		return;
	}

	if (kind === 'Area') {
		const series = chart.addSeries(AreaSeries, {
			lineColor: '#2563eb',
			topColor: 'rgba(37, 99, 235, 0.44)',
			bottomColor: 'rgba(37, 99, 235, 0.08)',
			lineWidth: 2,
		});
		series.setData(exampleAreaData);
		return;
	}

	if (kind === 'Baseline') {
		const series = chart.addSeries(BaselineSeries, {
			baseValue: { type: 'price', price: 100 },
			topLineColor: '#16a34a',
			topFillColor1: 'rgba(22, 163, 74, 0.32)',
			topFillColor2: 'rgba(22, 163, 74, 0.05)',
			bottomLineColor: '#dc2626',
			bottomFillColor1: 'rgba(220, 38, 38, 0.05)',
			bottomFillColor2: 'rgba(220, 38, 38, 0.32)',
		});
		series.setData(exampleBaselineData);
		return;
	}

	if (kind === 'Candlestick') {
		const series = chart.addSeries(CandlestickSeries, {
			upColor: '#16a34a',
			downColor: '#dc2626',
			borderVisible: false,
			wickUpColor: '#16a34a',
			wickDownColor: '#dc2626',
		});
		series.setData(exampleOhlcData);
		addCandlestickIndicators(chart, indicator);
		return;
	}

	if (kind === 'Bar') {
		const series = chart.addSeries(BarSeries, {
			upColor: '#16a34a',
			downColor: '#dc2626',
		});
		series.setData(exampleOhlcData);
		return;
	}

	addVolumeIndicators(chart, volumeIndicator);
}

function addVolumeIndicators(chart: IChartApi, indicator: VolumeIndicatorKind) {
	if (indicator === 'MACD') {
		const macd = calculateMacd(exampleOhlcData);
		const series = chart.addSeries(HistogramSeries, {
			priceLineVisible: false,
			lastValueVisible: false,
		});
		series.setData(macd.histogram);
		addPriceIndicator(chart, macd.dif, '#ff9800');
		addPriceIndicator(chart, macd.dea, '#8b5cf6');
		return;
	}

	if (indicator === 'KDJ') {
		const kdj = calculateKdj(exampleOhlcData);
		addPriceIndicator(chart, kdj.k, '#ff9800');
		addPriceIndicator(chart, kdj.d, '#8b5cf6');
		addPriceIndicator(chart, kdj.j, '#2196f3');
		return;
	}

	const series = chart.addSeries(HistogramSeries, {
		color: '#64748b',
		priceFormat: {
			type: 'volume',
		},
		priceLineVisible: false,
		lastValueVisible: false,
	});
	series.setData(exampleHistogramData);
	addPriceIndicator(chart, calculateVolumeMovingAverage(exampleHistogramData, 5), '#ff9800');
	addPriceIndicator(chart, calculateVolumeMovingAverage(exampleHistogramData, 10), '#8b5cf6');
	addPriceIndicator(chart, calculateVolumeMovingAverage(exampleHistogramData, 20), '#2196f3');
}

function addCandlestickIndicators(chart: IChartApi, indicator: PriceIndicatorKind) {
	if (indicator === 'BOLL') {
		const boll = calculateBollingerBands(exampleOhlcData, 20, 2);
		addPriceIndicator(chart, boll.mid, '#ff9800');
		addPriceIndicator(chart, boll.upper, '#8b5cf6');
		addPriceIndicator(chart, boll.lower, '#2196f3');
		return;
	}

	if (indicator === 'EMA') {
		addPriceIndicator(chart, calculateExponentialMovingAverage(exampleOhlcData, 12, 'close'), '#ff9800');
		addPriceIndicator(chart, calculateExponentialMovingAverage(exampleOhlcData, 26, 'close'), '#8b5cf6');
		return;
	}

	if (indicator === 'BBI') {
		addPriceIndicator(chart, calculateBbi(exampleOhlcData), '#ff9800');
		return;
	}

	addPriceIndicator(chart, calculateMovingAverage(exampleOhlcData, 5, 'close'), '#ff9800');
	addPriceIndicator(chart, calculateMovingAverage(exampleOhlcData, 10, 'close'), '#8b5cf6');
	addPriceIndicator(chart, calculateMovingAverage(exampleOhlcData, 30, 'close'), '#2196f3');
	addPriceIndicator(chart, calculateMovingAverage(exampleOhlcData, 60, 'close'), '#e91e63');
}

function getCandlestickIndicatorLegend(indicator: PriceIndicatorKind) {
	return candlestickIndicatorLegends[indicator];
}

function getVolumeIndicatorLegend(indicator: VolumeIndicatorKind) {
	return volumeIndicatorLegends[indicator];
}

function addPriceIndicator(
	chart: IChartApi,
	data: LineData<Time>[],
	color: string,
	lineStyle = LineStyle.Solid
) {
	const series = chart.addSeries(LineSeries, {
		color,
		lineStyle,
		lineWidth: 2,
		priceLineVisible: false,
		lastValueVisible: false,
	});
	series.setData(data);
}

function calculateMovingAverage(
	data: Array<CandlestickData<Time> & BarData<Time>>,
	period: number,
	field: 'open' | 'high' | 'low' | 'close'
) {
	return data.flatMap((point, index) => {
		if (index < period - 1) {
			return [];
		}

		const window = data.slice(index - period + 1, index + 1);
		const value = window.reduce((sum, item) => sum + item[field], 0) / period;

		return [{ time: point.time, value: roundPrice(value) }];
	});
}

function calculateExponentialMovingAverage(
	data: Array<CandlestickData<Time> & BarData<Time>>,
	period: number,
	field: 'open' | 'high' | 'low' | 'close'
) {
	const multiplier = 2 / (period + 1);
	let previousEma = 0;

	return data.flatMap((point, index) => {
		if (index < period - 1) {
			return [];
		}

		if (index === period - 1) {
			const window = data.slice(0, period);
			previousEma = window.reduce((sum, item) => sum + item[field], 0) / period;
		} else {
			previousEma = (point[field] - previousEma) * multiplier + previousEma;
		}

		return [{ time: point.time, value: roundPrice(previousEma) }];
	});
}

function calculateBollingerBands(data: Array<CandlestickData<Time> & BarData<Time>>, period: number, multiplier: number) {
	const mid: LineData<Time>[] = [];
	const upper: LineData<Time>[] = [];
	const lower: LineData<Time>[] = [];

	data.forEach((point, index) => {
		if (index < period - 1) {
			return;
		}

		const window = data.slice(index - period + 1, index + 1);
		const average = window.reduce((sum, item) => sum + item.close, 0) / period;
		const variance = window.reduce((sum, item) => sum + (item.close - average) ** 2, 0) / period;
		const standardDeviation = Math.sqrt(variance);

		mid.push({ time: point.time, value: roundPrice(average) });
		upper.push({ time: point.time, value: roundPrice(average + standardDeviation * multiplier) });
		lower.push({ time: point.time, value: roundPrice(average - standardDeviation * multiplier) });
	});

	return { mid, upper, lower };
}

function calculateBbi(data: Array<CandlestickData<Time> & BarData<Time>>) {
	const periods = [3, 6, 12, 24];

	return data.flatMap((point, index) => {
		if (index < Math.max(...periods) - 1) {
			return [];
		}

		const value =
			periods.reduce((sum, period) => {
				const window = data.slice(index - period + 1, index + 1);
				const average = window.reduce((windowSum, item) => windowSum + item.close, 0) / period;
				return sum + average;
			}, 0) / periods.length;

		return [{ time: point.time, value: roundPrice(value) }];
	});
}

function calculateMacd(data: Array<CandlestickData<Time> & BarData<Time>>) {
	const closeData = data.map((point) => ({ time: point.time, value: point.close }));
	const ema12 = calculateLineExponentialMovingAverage(closeData, 12);
	const ema26 = calculateLineExponentialMovingAverage(closeData, 26);
	const ema12ByTime = new Map(ema12.map((point) => [point.time, point.value]));
	const dif = ema26.flatMap((point) => {
		const fastValue = ema12ByTime.get(point.time);

		if (fastValue === undefined) {
			return [];
		}

		return [{ time: point.time, value: roundPrice(fastValue - point.value) }];
	});
	const dea = calculateLineExponentialMovingAverage(dif, 9);
	const deaByTime = new Map(dea.map((point) => [point.time, point.value]));
	const histogram = dif.flatMap((point) => {
		const signalValue = deaByTime.get(point.time);

		if (signalValue === undefined) {
			return [];
		}

		const value = roundPrice((point.value - signalValue) * 2);

		return [{
			time: point.time,
			value,
			color: value >= 0 ? 'rgba(22, 163, 74, 0.72)' : 'rgba(220, 38, 38, 0.72)',
		}];
	});

	return { dif, dea, histogram };
}

function calculateKdj(data: Array<CandlestickData<Time> & BarData<Time>>) {
	const period = 9;
	let previousK = 50;
	let previousD = 50;
	const k: LineData<Time>[] = [];
	const d: LineData<Time>[] = [];
	const j: LineData<Time>[] = [];

	data.forEach((point, index) => {
		if (index < period - 1) {
			return;
		}

		const window = data.slice(index - period + 1, index + 1);
		const highestHigh = Math.max(...window.map((item) => item.high));
		const lowestLow = Math.min(...window.map((item) => item.low));
		const rsv = highestHigh === lowestLow
			? 50
			: ((point.close - lowestLow) / (highestHigh - lowestLow)) * 100;
		const currentK = (2 / 3) * previousK + (1 / 3) * rsv;
		const currentD = (2 / 3) * previousD + (1 / 3) * currentK;
		const currentJ = 3 * currentK - 2 * currentD;

		k.push({ time: point.time, value: roundPrice(currentK) });
		d.push({ time: point.time, value: roundPrice(currentD) });
		j.push({ time: point.time, value: roundPrice(currentJ) });
		previousK = currentK;
		previousD = currentD;
	});

	return { k, d, j };
}

function calculateLineExponentialMovingAverage(data: LineData<Time>[], period: number) {
	const multiplier = 2 / (period + 1);
	let previousEma = 0;

	return data.flatMap((point, index) => {
		if (index < period - 1) {
			return [];
		}

		if (index === period - 1) {
			const window = data.slice(0, period);
			previousEma = window.reduce((sum, item) => sum + item.value, 0) / period;
		} else {
			previousEma = (point.value - previousEma) * multiplier + previousEma;
		}

		return [{ time: point.time, value: roundPrice(previousEma) }];
	});
}

function calculateVolumeMovingAverage(data: HistogramData<Time>[], period: number) {
	return data.flatMap((point, index) => {
		if (index < period - 1) {
			return [];
		}

		const window = data.slice(index - period + 1, index + 1);
		const value = window.reduce((sum, item) => sum + item.value, 0) / period;

		return [{ time: point.time, value: roundPrice(value) }];
	});
}

function createExtendedOhlcData(seedData: Array<CandlestickData<Time> & BarData<Time>>, targetLength: number) {
	const data = [...seedData];
	let last = data[data.length - 1];

	for (let index = data.length; index < targetLength; index += 1) {
		const wave = Math.sin(index / 4) * 1.8 + Math.cos(index / 9) * 1.2;
		const open = last.close;
		const close = roundPrice(Math.max(92, open + wave + (index % 5 - 2) * 0.35));
		const high = roundPrice(Math.max(open, close) + 1.4 + (index % 4) * 0.25);
		const low = roundPrice(Math.min(open, close) - 1.1 - (index % 3) * 0.28);

		last = {
			time: getNextDateString(last.time as string),
			open: roundPrice(open),
			high,
			low,
			close,
		};
		data.push(last);
	}

	return data;
}

function getNextDateString(dateString: string) {
	const [year, month, day] = dateString.split('-').map(Number);
	const date = new Date(Date.UTC(year, month - 1, day));
	date.setUTCDate(date.getUTCDate() + 1);

	return date.toISOString().slice(0, 10);
}

function createExtendedVolumeData(seedData: HistogramData<Time>[], ohlcData: Array<CandlestickData<Time> & BarData<Time>>) {
	return ohlcData.map((bar, index) => {
		const seeded = seedData[index];

		if (seeded) {
			return seeded;
		}

		const range = bar.high - bar.low;
		const value = Math.round(9000 + range * 2600 + Math.abs(Math.sin(index / 3)) * 5200);

		return {
			time: bar.time,
			value,
			color: bar.close >= bar.open ? '#16a34a' : '#dc2626',
		};
	});
}

function roundPrice(value: number) {
	return Number(value.toFixed(2));
}

function startContinuousScroll(
	chart: IChartApi,
	latestPointRef: LatestPointRef,
	latestValueRef: LatestValueRef,
	visibleBarsRef: VisibleBarsRef,
	rightOffsetBarsRef: RightOffsetBarsRef,
	manualControlUntilRef: ManualControlUntilRef,
	pointIntervalSeconds: LivePointInterval,
	series: ISeriesApi<'Area', Time>,
	container: HTMLDivElement,
	frameRef: AnimationFrameRef
) {
	const timeScale = chart.timeScale();

	if (frameRef.current !== null) {
		window.cancelAnimationFrame(frameRef.current);
	}

	const tick = () => {
		const { logicalIndex, time } = latestPointRef.current;
		const baseRange = getTargetLogicalRange(logicalIndex, visibleBarsRef.current, rightOffsetBarsRef.current);
		const secondProgress = Math.max(0, (Date.now() / 1000 - time) / pointIntervalSeconds);
		const from = baseRange.from + secondProgress;
		const to = baseRange.to + secondProgress;
		const priceY = series.priceToCoordinate(latestValueRef.current);

		if (Date.now() >= manualControlUntilRef.current) {
			timeScale.setVisibleLogicalRange({ from, to });
		}
		updateCurrentTimeAnchor(container, chart, time);
		if (priceY !== null) {
			container.style.setProperty('--current-price-y', `${priceY}px`);
		}
		frameRef.current = window.requestAnimationFrame(tick);
	};

	frameRef.current = window.requestAnimationFrame(tick);
}

function getRandomInt(min: number, max: number) {
	return Math.floor(Math.random() * (max - min + 1)) + min;
}

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

function pauseAutoFollow(manualControlUntilRef: ManualControlUntilRef) {
	manualControlUntilRef.current = Date.now() + MANUAL_CONTROL_HOLD_MS;
}

function syncRangeRefsFromChart(
	chart: IChartApi,
	latestPointRef: LatestPointRef,
	visibleBarsRef: VisibleBarsRef,
	rightOffsetBarsRef: RightOffsetBarsRef
) {
	const range = chart.timeScale().getVisibleLogicalRange();

	if (range) {
		visibleBarsRef.current = clamp(range.to - range.from, MIN_VISIBLE_BARS, MAX_VISIBLE_BARS);
		rightOffsetBarsRef.current = range.to - latestPointRef.current.logicalIndex;
	}
}

function scheduleRangeRefsSync(
	chart: IChartApi,
	latestPointRef: LatestPointRef,
	visibleBarsRef: VisibleBarsRef,
	rightOffsetBarsRef: RightOffsetBarsRef,
	frameRef: AnimationFrameRef
) {
	if (frameRef.current !== null) {
		return;
	}

	frameRef.current = window.requestAnimationFrame(() => {
		syncRangeRefsFromChart(chart, latestPointRef, visibleBarsRef, rightOffsetBarsRef);
		frameRef.current = null;
	});
}

function updateCurrentTimeAnchor(container: HTMLDivElement, chart: IChartApi, time: number) {
	const currentX = chart.timeScale().timeToCoordinate(time as UTCTimestamp);

	if (currentX !== null) {
		container.style.setProperty('--current-time-x', `${currentX}px`);
	}
}

function formatTimeTick(time: Time, pointIntervalSeconds: LivePointInterval) {
	if (typeof time !== 'number') {
		return String(time);
	}

	const date = new Date(time * 1000);
	const year = date.getUTCFullYear();
	const month = `${date.getUTCMonth() + 1}`.padStart(2, '0');
	const day = `${date.getUTCDate()}`.padStart(2, '0');

	if (pointIntervalSeconds >= 2592000) {
		return `${year}-${month}`;
	}

	if (pointIntervalSeconds >= 86400) {
		return `${month}-${day}`;
	}

	const hours = `${date.getUTCHours()}`.padStart(2, '0');
	const minutes = `${date.getUTCMinutes()}`.padStart(2, '0');
	const seconds = `${date.getUTCSeconds()}`.padStart(2, '0');

	return `${hours}:${minutes}:${seconds}`;
}

function createRandomUpdateOffsets(count: number) {
	return Array.from({ length: count }, () => getRandomInt(1, 999)).sort((a, b) => a - b);
}

function getPointTime(point: AreaDataPoint | undefined) {
	return typeof point?.time === 'number' ? point.time : Math.floor(Date.now() / 1000);
}

function createNextValue(previousValue: number): number {
	const drift = Math.sin(Date.now() / 1600) * 0.18;
	const change = (Math.random() - 0.48) * 0.9 + drift;
	const nextValue = Math.min(36, Math.max(18, previousValue + change));

	return Number(nextValue.toFixed(2));
}
