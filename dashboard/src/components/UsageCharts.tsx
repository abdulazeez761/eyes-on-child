import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
} from 'chart.js';
import { Bar, Line } from 'react-chartjs-2';
import type { TopAppStat } from '../api/types';

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  Filler,
  Tooltip,
  Legend,
);

export function DailyScreenTimeChart({
  series,
}: {
  series: Array<{ date: string; total_duration_ms: number }>;
}) {
  const data = {
    labels: series.map((s) => s.date.slice(5)),
    datasets: [
      {
        label: 'Minutes',
        data: series.map((s) => Math.round(s.total_duration_ms / 60_000)),
        borderColor: '#1d4ed8',
        backgroundColor: 'rgba(29, 78, 216, 0.12)',
        fill: true,
        tension: 0.3,
      },
    ],
  };

  return (
    <div className="h-64 w-full">
      <Line
        data={data}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: { beginAtZero: true, title: { display: true, text: 'Minutes' } },
          },
        }}
      />
    </div>
  );
}

export function TopAppsBarChart({ apps }: { apps: TopAppStat[] }) {
  const top = apps.slice(0, 6);
  const data = {
    labels: top.map((a) => a.app_name),
    datasets: [
      {
        label: 'Minutes',
        data: top.map((a) => Math.round(a.total_duration_ms / 60_000)),
        backgroundColor: top.map((a) => (a.has_unusually_long_session ? '#d97706' : '#0f766e')),
        borderRadius: 6,
      },
    ],
  };

  return (
    <div className="h-64 w-full">
      <Bar
        data={data}
        options={{
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            y: { beginAtZero: true, title: { display: true, text: 'Minutes' } },
          },
        }}
      />
    </div>
  );
}
