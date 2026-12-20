import { useEffect, useMemo, useRef, useState } from "react";

import {
  Home,
  BarChart3,
  History,
  Bell,
  Settings,
  ShieldCheck,
  Activity,
  Gauge,
  Flame,
  AlertTriangle,
  Power,
  CheckCircle,
  AlertCircle,
  Clock,
  User,
  Lock,
  SlidersHorizontal,
  Cpu,
  Wifi,
  TrendingUp,
  TrendingDown,
  Minus,
  Brain,
  Zap,
  Download,
  RotateCcw,
  Database,
  CircleGauge,
  LogIn,
  LogOut,
} from "lucide-react";

import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
} from "recharts";

import { ref, set, push, onValue } from "firebase/database";
import { database, auth } from "./firebase";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";

import "./App.css";

/* ================================================== */
/* CONSTANTS                                          */
/* ================================================== */

const DEVICE_ID = "SMARTGAS_001";

const WARNING_THRESHOLD = 850; // valve closes + warning alarm
const CRITICAL_THRESHOLD = 1200; // continuous alarm

const MAX_NOTIFICATIONS = 30;
const MAX_EVENTS = 100;
const MAX_CHART_POINTS = 30;

const CHART_INTERVAL_MS = 5000; // one chart point every 5 seconds
const STALE_AFTER_MS = 30000; // device considered offline after 30s of no change

/* ================================================== */
/* HELPERS                                            */
/* ================================================== */

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// Shows "--" instead of "null", "NaN" or "undefined"
const fmt = (value, unit = "") =>
  isNum(value) ? `${value}${unit}` : "--";

// Accepts epoch ms, epoch seconds-less values (e.g. millis()), or ISO strings
const toDate = (value) => {
  if (isNum(value) && value > 1e12) return new Date(value);
  if (typeof value === "string") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
};

/* ================================================== */
/* MAIN APP                                           */
/* ================================================== */

function DashboardApp() {
  const [activePage, setActivePage] = useState("Dashboard");

  const [gasLevel, setGasLevel] = useState(null);
  const [pressure, setPressure] = useState(null);
  const [fireRisk, setFireRisk] = useState("Unavailable");
  const [valveStatus, setValveStatus] = useState("Unknown");
  const [deviceStatus, setDeviceStatus] = useState(null); // SAFE / WARNING / CRITICAL from the ESP32
  const [connectionStatus, setConnectionStatus] =
    useState("Disconnected");

  const [lastUpdated, setLastUpdated] = useState(null);
  const [now, setNow] = useState(Date.now());

  const [chartData, setChartData] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [events, setEvents] = useState([]);

  const [prediction, setPrediction] = useState({
    status: "No Leak Detected",
    trend: "Stable",
    projected: null,
    confidence: 0,
    explanation: "Waiting for enough sensor readings.",
    rate: 0,
  });

  const [systemMode] = useState("Automatic");

  /* ---------- auth (optional admin login) ---------- */
  const [isAdmin, setIsAdmin] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);

  /* ---------- refs ---------- */
  const latestRef = useRef({
    gasLevel: null,
    pressure: null,
    updatedAt: 0,
  });
  const lastRawRef = useRef("");
  const firstPointRef = useRef(false);
  const prevStatusRef = useRef("SAFE");

  /*
   * ==================================================
   * AUTH LISTENER
   * Everyone can view. Only signed-in users can control.
   * ==================================================
   */

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setIsAdmin(Boolean(user));
    });

    return () => unsubscribe();
  }, []);

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError("");

    try {
      await signInWithEmailAndPassword(auth, email, password);
      setShowLogin(false);
      setEmail("");
      setPassword("");
    } catch (error) {
      console.error("Login failed:", error);
      setLoginError("Incorrect email or password.");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  /*
   * ==================================================
   * CLOCK TICK (used for offline detection)
   * ==================================================
   */

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  /*
   * ==================================================
   * NOTIFICATIONS / EVENTS HELPERS
   * ==================================================
   */

  const addNotification = (message, type = "info") => {
    const notification = {
      id: Date.now() + Math.random(),
      message,
      type,
      time: new Date(),
    };

    setNotifications((previous) =>
      [notification, ...previous].slice(0, MAX_NOTIFICATIONS)
    );
  };

  // Only signed-in users write events, so viewers never create duplicates
  const saveEvent = (type, message, level = gasLevel, action = "") => {
    if (!isAdmin) return;

    const eventRef = push(
      ref(database, `devices/${DEVICE_ID}/events`)
    );

    set(eventRef, {
      type,
      message,
      gasLevel: isNum(level) ? level : null,
      action,
      deviceId: DEVICE_ID,
      time: new Date().toLocaleString(),
      timestamp: Date.now(),
    }).catch((error) => {
      console.error("Event save failed:", error);
    });
  };

  /*
   * ==================================================
   * FIREBASE DEVICE LISTENER
   * ==================================================
   */

  useEffect(() => {
    const deviceRef = ref(database, `devices/${DEVICE_ID}`);

    const unsubscribe = onValue(
      deviceRef,
      (snapshot) => {
        const data = snapshot.val();

        if (!data) {
          setConnectionStatus("No Data");
          return;
        }

        setConnectionStatus("Connected");

        if (isNum(data.pressure)) {
          setPressure(data.pressure);
          latestRef.current.pressure = data.pressure;
        }

        if (data.fireRisk) setFireRisk(data.fireRisk);
        if (data.valveStatus) setValveStatus(data.valveStatus);
        if (data.status) setDeviceStatus(data.status);

        if (isNum(data.gasLevel)) {
          setGasLevel(data.gasLevel);
          latestRef.current.gasLevel = data.gasLevel;

          // This listener also fires when "events" changes, so only treat it
          // as a NEW reading when the gas value or timestamp really changed.
          const raw = `${data.gasLevel}|${data.lastUpdated ?? ""}`;

          if (raw !== lastRawRef.current) {
            lastRawRef.current = raw;

            const updated = toDate(data.lastUpdated);
            latestRef.current.updatedAt = updated.getTime();
            setLastUpdated(updated);

            // Show the first reading immediately
            if (!firstPointRef.current) {
              firstPointRef.current = true;

              setChartData([
                {
                  time: new Date().toLocaleTimeString(),
                  gasLevel: data.gasLevel,
                  pressure: isNum(data.pressure)
                    ? data.pressure
                    : null,
                },
              ]);
            }
          }
        }
      },
      (error) => {
        console.error("Firebase listener error:", error);
        setConnectionStatus("Disconnected");
      }
    );

    return () => unsubscribe();
  }, []);

  /*
   * ==================================================
   * CHART SAMPLER – one point every 5 seconds
   * ==================================================
   */

  useEffect(() => {
    const id = setInterval(() => {
      const latest = latestRef.current;

      if (!isNum(latest.gasLevel)) return;
      if (Date.now() - latest.updatedAt > STALE_AFTER_MS) return;

      setChartData((previous) => [
        ...previous.slice(-(MAX_CHART_POINTS - 1)),
        {
          time: new Date().toLocaleTimeString(),
          gasLevel: latest.gasLevel,
          pressure: latest.pressure,
        },
      ]);
    }, CHART_INTERVAL_MS);

    return () => clearInterval(id);
  }, []);

  /*
   * ==================================================
   * EVENTS LISTENER
   * ==================================================
   */

  useEffect(() => {
    const eventsRef = ref(database, `devices/${DEVICE_ID}/events`);

    const unsubscribe = onValue(
      eventsRef,
      (snapshot) => {
        const data = snapshot.val();

        if (!data) {
          setEvents([]);
          return;
        }

        const eventList = Object.entries(data)
          .map(([id, event]) => ({ id, ...event }))
          .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
          .slice(0, MAX_EVENTS);

        setEvents(eventList);
      },
      (error) => {
        console.error("Events listener error:", error);
      }
    );

    return () => unsubscribe();
  }, []);

  /*
   * ==================================================
   * PREDICTION ENGINE
   * ==================================================
   */

  useEffect(() => {
    const current = isNum(gasLevel)
      ? gasLevel
      : chartData.length > 0
      ? chartData[chartData.length - 1].gasLevel
      : null;

    if (chartData.length < 4 || !isNum(current)) {
      setPrediction({
        status: "No Leak Detected",
        trend: "Stable",
        projected: current,
        confidence: 0,
        explanation: "Waiting for enough sensor readings.",
        rate: 0,
      });
      return;
    }

    const recent = chartData.slice(-8);
    const first = recent[0].gasLevel;
    const last = recent[recent.length - 1].gasLevel;
    const steps = recent.length - 1;

    const averageChange = (last - first) / steps;

    let rising = 0;
    let falling = 0;

    for (let i = 1; i < recent.length; i++) {
      const change = recent[i].gasLevel - recent[i - 1].gasLevel;
      if (change > 0) rising++;
      else if (change < 0) falling++;
    }

    const directionalConsistency = Math.max(rising, falling) / steps;

    // 6 samples * 5 s = 30 s ahead
    const projected = Math.max(
      0,
      Math.min(4095, Math.round(current + averageChange * 6))
    );

    let trend = "Stable";
    if (averageChange > 1) trend = "Rising";
    else if (averageChange < -1) trend = "Falling";

    let status = "No Leak Detected";
    let explanation = "Gas level is currently stable.";

    if (current >= CRITICAL_THRESHOLD) {
      status = "High Leak Risk";
      explanation =
        "Critical gas concentration detected. Immediate attention is required.";
    } else if (averageChange >= 3 && directionalConsistency >= 0.6) {
      status = "High Leak Risk";
      explanation =
        "Gas concentration is increasing rapidly and consistently.";
    } else if (averageChange > 1 && directionalConsistency >= 0.6) {
      status = "Possible Gas Leak";
      explanation =
        "Gas concentration is showing a sustained upward trend.";
    } else if (averageChange < -1 && directionalConsistency >= 0.6) {
      status = "Gas Dissipating";
      explanation = "Gas concentration is decreasing.";
    }

    const confidence = Math.min(
      99,
      Math.round(
        directionalConsistency *
          100 *
          Math.min(chartData.length / 8, 1)
      )
    );

    setPrediction({
      status,
      trend,
      projected,
      confidence,
      explanation,
      rate: Number(averageChange.toFixed(2)),
    });
  }, [chartData, gasLevel]);

  /*
   * ==================================================
   * INTELLIGENT SAFETY SYSTEM
   * Uses a ref for the previous status so it only reacts to
   * real transitions (no loops, no false "recovery" on load).
   * ==================================================
   */

  useEffect(() => {
    if (!isNum(gasLevel)) return;

    let currentStatus = "SAFE";

    if (
      gasLevel >= CRITICAL_THRESHOLD ||
      prediction.status === "High Leak Risk"
    ) {
      currentStatus = "CRITICAL";
    } else if (
      gasLevel >= WARNING_THRESHOLD ||
      prediction.status === "Possible Gas Leak"
    ) {
      currentStatus = "WARNING";
    }

    const previousStatus = prevStatusRef.current;

    if (currentStatus === previousStatus) return;

    prevStatusRef.current = currentStatus;

    if (currentStatus === "CRITICAL") {
      addNotification(
        valveStatus === "CLOSED"
          ? "Critical gas condition detected. Valve is closed."
          : "Critical gas condition detected. Closing valve automatically.",
        "critical"
      );

      // The ESP32 closes the valve itself (at the warning level) and reopens
      // it automatically when the air is safe again. The browser must NOT send
      // STOP here, otherwise the valve would stay closed after the gas clears.
      if (isAdmin) {
        saveEvent(
          "CRITICAL",
          "Critical gas level detected. Valve closed by the device.",
          gasLevel,
          "AUTO SHUTOFF"
        );
      }
    }

    if (currentStatus === "WARNING") {
      addNotification(
        "Warning: elevated gas level or increasing leak trend detected.",
        "warning"
      );

      saveEvent("WARNING", "Gas warning detected.", gasLevel, "WARNING");
    }

    if (currentStatus === "SAFE") {
      addNotification(
        "Gas level has returned to a safe condition.",
        "success"
      );

      saveEvent(
        "RECOVERY",
        "Gas level returned to safe range.",
        gasLevel,
        "RECOVERY"
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gasLevel, prediction.status]);

  /*
   * ==================================================
   * MANUAL CONTROLS (signed-in users only)
   * ==================================================
   */

  const handleEmergencyStop = async () => {
    if (!isAdmin) {
      addNotification("Sign in to control the valve.", "warning");
      return;
    }

    try {
      await set(
        ref(database, `devices/${DEVICE_ID}/command`),
        "STOP"
      );

      addNotification(
        "Emergency stop sent. Closing gas valve.",
        "critical"
      );

      saveEvent(
        "MANUAL STOP",
        "User manually stopped gas supply.",
        gasLevel,
        "MANUAL STOP"
      );
    } catch (error) {
      console.error("Manual stop failed:", error);
      addNotification(
        "Unable to communicate with the valve controller.",
        "critical"
      );
    }
  };

  const handleReopen = async () => {
    if (!isAdmin) {
      addNotification("Sign in to control the valve.", "warning");
      return;
    }

    if (!isNum(gasLevel)) {
      addNotification(
        "Cannot reopen valve without a live gas reading.",
        "warning"
      );
      return;
    }

    if (gasLevel >= WARNING_THRESHOLD) {
      addNotification(
        "Valve cannot be reopened while the gas level is elevated.",
        "critical"
      );
      return;
    }

    // Use the device's own status too (it stays WARNING a little longer
    // than the raw reading because of its hysteresis margin).
    if (deviceStatus && deviceStatus !== "SAFE") {
      addNotification(
        "Valve cannot be reopened yet: the device still reports a gas warning.",
        "warning"
      );
      return;
    }

   
      

    try {
      await set(
        ref(database, `devices/${DEVICE_ID}/command`),
        "OPEN"
      );

      addNotification("Valve open command sent.", "success");

      saveEvent(
        "VALVE OPEN",
        "Gas valve reopened by user.",
        gasLevel,
        "OPEN"
      );
    } catch (error) {
      console.error("Valve reopen failed:", error);
      addNotification("Unable to reopen the gas valve.", "critical");
    }
  };

  /*
   * ==================================================
   * ANALYTICS
   * ==================================================
   */

  const gasValues = chartData
    .map((item) => Number(item.gasLevel))
    .filter((value) => Number.isFinite(value));

  const averageGas =
    gasValues.length > 0
      ? Math.round(
          gasValues.reduce((sum, value) => sum + value, 0) /
            gasValues.length
        )
      : gasLevel;

  const maxGas = gasValues.length > 0 ? Math.max(...gasValues) : gasLevel;
  const minGas = gasValues.length > 0 ? Math.min(...gasValues) : gasLevel;

  const criticalEvents = events.filter((e) => e.type === "CRITICAL").length;
  const warningEvents = events.filter((e) => e.type === "WARNING").length;
  const automaticShutoffs = events.filter(
    (e) => e.action === "AUTO SHUTOFF"
  ).length;
  const manualStops = events.filter((e) => e.type === "MANUAL STOP").length;

  const safeReadings = gasValues.filter(
    (v) => v < WARNING_THRESHOLD
  ).length;

  const warningReadings = gasValues.filter(
    (v) => v >= WARNING_THRESHOLD && v < CRITICAL_THRESHOLD
  ).length;

  const criticalReadings = gasValues.filter(
    (v) => v >= CRITICAL_THRESHOLD
  ).length;

  const safetyPercentage =
    gasValues.length > 0
      ? Math.round((safeReadings / gasValues.length) * 100)
      : 0;

  /*
   * ==================================================
   * REPORT EXPORT
   * ==================================================
   */

  const exportReport = () => {
    if (chartData.length === 0) {
      addNotification("No readings available to export yet.", "warning");
      return;
    }

    const rows = [
      ["Time", "Gas Level (ADC)", "Pressure (bar)"],
      ...chartData.map((item) => [
        `"${item.time}"`,
        item.gasLevel ?? "",
        item.pressure ?? "",
      ]),
    ];

    const csv = rows.map((row) => row.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = `smartgas-report-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    link.click();

    URL.revokeObjectURL(url);

    addNotification("Gas monitoring report exported successfully.", "success");
  };

  const resetChart = () => {
    setChartData([]);
    addNotification("Live chart history has been cleared.", "success");
  };

  /*
   * ==================================================
   * DERIVED STATE
   * ==================================================
   */

  const hasData = isNum(gasLevel);

  const deviceOnline =
    connectionStatus === "Connected" &&
    lastUpdated !== null &&
    now - lastUpdated.getTime() < STALE_AFTER_MS;

   const systemStatus = useMemo(() => {
    if (deviceOnline && deviceStatus) return deviceStatus;
    if (!isNum(gasLevel)) return "SAFE";
    if (gasLevel >= CRITICAL_THRESHOLD) return "CRITICAL";
    if (gasLevel >= WARNING_THRESHOLD) return "WARNING";
    return "SAFE";
  }, [gasLevel, deviceStatus, deviceOnline]);

  const getPredictionIcon = () => {
    if (prediction.status === "High Leak Risk")
      return <AlertTriangle size={27} />;
    if (prediction.status === "Possible Gas Leak")
      return <AlertCircle size={27} />;
    if (prediction.status === "Gas Dissipating")
      return <TrendingDown size={27} />;
    return <Brain size={27} />;
  };

  const getPredictionClass = () => {
    if (prediction.status === "High Leak Risk") return "prediction-critical";
    if (prediction.status === "Possible Gas Leak")
      return "prediction-warning";
    if (prediction.status === "Gas Dissipating") return "prediction-safe";
    return "prediction-normal";
  };

  /*
   * ==================================================
   * PAGES
   * NOTE: these are plain render functions (called as
   * renderDashboard()) and NOT components. Defining components
   * inside a component makes React remount them on every update,
   * which resets the chart and causes flicker.
   * ==================================================
   */

  const renderDashboard = () => (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="eyebrow">SMART SAFETY MONITORING</div>
          <h1>Smart Gas Safety System</h1>
          <p>
            Real-time gas monitoring, prediction and automatic safety
            control.
          </p>
        </div>

        <div
          className={`connection-badge ${
            deviceOnline ? "online" : "offline"
          }`}
        >
          <Wifi size={16} />
          {deviceOnline
            ? "Connected"
            : connectionStatus === "Connected"
            ? "Device Offline"
            : connectionStatus}
        </div>
      </div>

      {/* SYSTEM STATUS */}
      <div className={`home-card ${systemStatus.toLowerCase()}`}>
        <div className="home-icon">
          {systemStatus === "CRITICAL" ? (
            <AlertTriangle size={30} />
          ) : systemStatus === "WARNING" ? (
            <AlertCircle size={30} />
          ) : (
            <ShieldCheck size={30} />
          )}
        </div>

        <div className="status-copy">
          <span>System Status</span>

          <h2>
            {!hasData
              ? "WAITING FOR DEVICE"
              : systemStatus === "SAFE"
              ? "ALL SYSTEMS NORMAL"
              : systemStatus}
          </h2>

          <p>
            Last updated{" "}
            {lastUpdated ? lastUpdated.toLocaleTimeString() : "--"}
          </p>
        </div>

        <div className="status-pills">
          <span>
            <CircleGauge size={15} />
            Automatic Mode
          </span>

          <span>
            <Database size={15} />
            Firebase Sync
          </span>
        </div>
      </div>

      {/* SENSOR CARDS */}
      <div className="dashboard-grid">
        <SensorCard
          icon={<Activity size={24} />}
          title="Gas Sensor (Raw ADC)"
          value={fmt(gasLevel)}
          type="gas"
          extra={
            <div className="progress">
              <div
                style={{
                  width: `${Math.min(
                    ((hasData ? gasLevel : 0) / 4095) * 100,
                    100
                  )}%`,
                }}
              />
            </div>
          }
        />

        <SensorCard
          icon={<Gauge size={24} />}
          title="Pressure"
          value={fmt(pressure, " bar")}
          type="pressure"
        />

        <SensorCard
          icon={<Flame size={24} />}
          title="Fire Risk"
          value={fireRisk}
          type="fire"
        />

        <SensorCard
          icon={<Power size={24} />}
          title="Valve"
          value={valveStatus}
          type="valve"
        />
      </div>

      {/* PREDICTION */}
      <div className={`prediction-card ${getPredictionClass()}`}>
        <div className="prediction-main">
          <div className="prediction-icon">{getPredictionIcon()}</div>

          <div>
            <span className="small-label">INTELLIGENT LEAK ANALYSIS</span>
            <h2>{prediction.status}</h2>
            <p>{prediction.explanation}</p>
          </div>
        </div>

        <div className="prediction-stats">
          <PredictionStat
            label="Trend"
            value={
              <>
                {prediction.trend === "Rising" && <TrendingUp size={17} />}
                {prediction.trend === "Falling" && (
                  <TrendingDown size={17} />
                )}
                {prediction.trend === "Stable" && <Minus size={17} />}
                {prediction.trend}
              </>
            }
          />

          <PredictionStat label="Current" value={fmt(gasLevel, " ADC")} />

          <PredictionStat
            label="Projected 30s"
            value={fmt(prediction.projected, " ADC")}
          />

          <PredictionStat
            label="Confidence"
            value={`${prediction.confidence}%`}
          />
        </div>
      </div>

      {/* CHART */}
      <div className="chart-card">
        <div className="section-title">
          <div>
            <h2>Live Gas Monitoring</h2>
            <p>Continuous sensor readings from the SmartGas device</p>
          </div>

          <div className="section-actions">
            <button
              className="icon-button"
              onClick={resetChart}
              title="Reset chart"
            >
              <RotateCcw size={17} />
            </button>

            <Activity size={22} />
          </div>
        </div>

        <div className="chart-container">
          {chartData.length === 0 ? (
            <div className="chart-empty">
              <Activity size={30} />
              Collecting sensor readings...
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={chartData}
                margin={{ top: 10, right: 16, left: 8, bottom: 8 }}
              >
                <CartesianGrid
                  stroke="#e5e7eb"
                  strokeDasharray="4 5"
                  vertical={true}
                />

                <XAxis
                  dataKey="time"
                  tick={{ fill: "#64748b", fontSize: 12 }}
                  tickLine={false}
                  axisLine={{ stroke: "#cbd5e1" }}
                  minTickGap={24}
                />

                <YAxis
                  domain={[0, 4095]}
                  tick={{ fill: "#64748b", fontSize: 12 }}
                  tickLine={false}
                  axisLine={false}
                  width={58}
                />

                <Tooltip
                  contentStyle={{
                    borderRadius: 12,
                    border: "1px solid #e2e8f0",
                    boxShadow: "0 4px 14px rgba(0,0,0,0.08)",
                  }}
                  formatter={(value) => [`${value} ADC`, "Gas sensor"]}
                />

                <Area
                  type="monotone"
                  dataKey="gasLevel"
                  name="Gas Sensor (Raw ADC)"
                  stroke="#2563eb"
                  fill="#2563eb"
                  strokeWidth={2.5}
                  fillOpacity={0.1}
                  dot={false}
                  activeDot={{ r: 4 }}
                  isAnimationActive={false}
                  connectNulls={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className="chart-legend">
          <span>
            <i />
            Gas concentration
          </span>

          <span>
            <Clock size={13} />
            Updates every 5 seconds
          </span>
        </div>
      </div>

      {/* EMERGENCY */}
      <div className="emergency-card">
        <div className="emergency-content">
          <div className="emergency-icon">
            <Zap size={26} />
          </div>

          <div>
            <h2>Emergency Gas Control</h2>
            <p>Immediately close or reopen the monitored gas valve.</p>
          </div>
        </div>

        <div className="valve-state">
          <span>Current Valve Status</span>

          <strong
            className={
              valveStatus === "OPEN" ? "valve-open" : "valve-closed"
            }
          >
            {valveStatus}
          </strong>
        </div>

        {isAdmin ? (
          <div className="emergency-buttons">
            <button
              className="stop-button"
              onClick={handleEmergencyStop}
              disabled={valveStatus === "CLOSED"}
            >
              <Power size={20} />
              STOP GAS
            </button>

            <button
              className="reopen-button"
              onClick={handleReopen}
              disabled={valveStatus === "OPEN"}
            >
              <CheckCircle size={20} />
              REOPEN VALVE
            </button>
          </div>
        ) : (
          <div className="emergency-buttons">
            <p style={{ margin: 0, opacity: 0.8 }}>
              View-only mode. Sign in as admin to control the valve.
            </p>
          </div>
        )}
      </div>

      {/* RECENT NOTIFICATIONS */}
      <div className="notifications-card">
        <div className="section-title">
          <div>
            <h2>Recent Notifications</h2>
            <p>Latest safety system messages</p>
          </div>

          <Bell size={22} />
        </div>

        {notifications.length === 0 ? (
          <div className="empty-state">
            <CheckCircle size={22} />
            No new notifications
          </div>
        ) : (
          notifications
            .slice(0, 5)
            .map((notification) => (
              <NotificationItem
                key={notification.id}
                notification={notification}
              />
            ))
        )}
      </div>
    </div>
  );

  const renderReports = () => (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="eyebrow">DATA & INSIGHTS</div>
          <h1>Advanced Analytics</h1>
          <p>Gas safety performance, trends and system health.</p>
        </div>

        <button className="export-button" onClick={exportReport}>
          <Download size={17} />
          Export Report
        </button>
      </div>

      <h2 className="analytics-heading">Gas Level Statistics</h2>

      <div className="analytics-grid">
        <AnalyticsCard
          icon={<Activity />}
          title="Current Gas"
          value={fmt(gasLevel, " ADC")}
          description="Latest sensor reading"
          className="blue"
        />

        <AnalyticsCard
          icon={<BarChart3 />}
          title="Average Gas"
          value={fmt(averageGas, " ADC")}
          description="Average this session"
          className="purple"
        />

        <AnalyticsCard
          icon={<TrendingUp />}
          title="Maximum Gas"
          value={fmt(maxGas, " ADC")}
          description="Highest this session"
          className="red"
        />

        <AnalyticsCard
          icon={<TrendingDown />}
          title="Minimum Gas"
          value={fmt(minGas, " ADC")}
          description="Lowest this session"
          className="green"
        />
      </div>

      <h2 className="analytics-heading">Safety Events</h2>

      <div className="analytics-grid">
        <AnalyticsCard
          icon={<AlertTriangle />}
          title="Critical Events"
          value={criticalEvents}
          description="Critical safety events"
          className="red"
        />

        <AnalyticsCard
          icon={<AlertCircle />}
          title="Warnings"
          value={warningEvents}
          description="Warning events"
          className="orange"
        />

        <AnalyticsCard
          icon={<Power />}
          title="Auto Shutoffs"
          value={automaticShutoffs}
          description="Automatic valve closures"
          className="purple"
        />

        <AnalyticsCard
          icon={<Power />}
          title="Manual Stops"
          value={manualStops}
          description="User emergency stops"
          className="blue"
        />
      </div>

      {/* SAFETY SCORE */}
      <div className="safety-score-card">
        <div className="score-circle">
          <strong>{safetyPercentage}%</strong>
          <span>Safe</span>
        </div>

        <div className="score-content">
          <span className="small-label">CURRENT SAFETY SCORE</span>
          <h2>Monitoring Performance</h2>
          <p>
            Percentage of recorded readings below the warning threshold.
          </p>

          <div className="score-bar">
            <div style={{ width: `${safetyPercentage}%` }} />
          </div>
        </div>
      </div>

      <h2 className="analytics-heading">Reading Distribution</h2>

      <div className="distribution-card">
        <DistributionRow
          label="Safe"
          count={safeReadings}
          total={gasValues.length}
          className="safe"
        />

        <DistributionRow
          label="Warning"
          count={warningReadings}
          total={gasValues.length}
          className="warning"
        />

        <DistributionRow
          label="Critical"
          count={criticalReadings}
          total={gasValues.length}
          className="critical"
        />
      </div>

      <h2 className="analytics-heading">Prediction Analytics</h2>

      <div className="prediction-analytics">
        <div className="prediction-analysis-left">
          <div className="brain-large">
            <Brain size={34} />
          </div>

          <div>
            <span>CURRENT PREDICTION</span>
            <h2>{prediction.status}</h2>
            <p>{prediction.explanation}</p>
          </div>
        </div>

        <div className="prediction-analysis-values">
          <div>
            <span>Trend</span>
            <strong>{prediction.trend}</strong>
          </div>

          <div>
            <span>Change / 5 sec</span>
            <strong>{prediction.rate} ADC / 5 sec</strong>
          </div>

          <div>
            <span>Projected</span>
            <strong>{fmt(prediction.projected, " ADC")}</strong>
          </div>

          <div>
            <span>Confidence</span>
            <strong>{prediction.confidence}%</strong>
          </div>
        </div>
      </div>

      <h2 className="analytics-heading">Device Health</h2>

      <div className="device-health-grid">
        <HealthItem
          icon={<Cpu />}
          title="Device ID"
          value={DEVICE_ID}
          status={deviceOnline ? "Active" : "Inactive"}
        />

        <HealthItem
          icon={<Wifi />}
          title="Firebase"
          value={connectionStatus}
          status={connectionStatus === "Connected" ? "Online" : "Offline"}
        />

        <HealthItem
          icon={<Power />}
          title="Valve"
          value={valveStatus}
          status={valveStatus === "OPEN" ? "Operational" : "Closed"}
        />

        <HealthItem
          icon={<Clock />}
          title="Last Update"
          value={lastUpdated ? lastUpdated.toLocaleTimeString() : "--"}
          status={deviceOnline ? "Live" : "Stale"}
        />
      </div>

      <div className="safety-summary">
        <ShieldCheck size={30} />

        <div>
          <h2>Software Safety System Operational</h2>
          <p>
            Live monitoring, trend analysis, intelligent alerts, automatic
            shutoff logic and Firebase synchronization are active.
          </p>
        </div>
      </div>
    </div>
  );

  const renderEvents = () => (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="eyebrow">SAFETY LOG</div>
          <h1>Past Events</h1>
          <p>Complete safety event history.</p>
        </div>

        <History size={25} />
      </div>

      <div className="events-card">
        <div className="events-header">
          <span>EVENT</span>
          <span>GAS</span>
          <span>ACTION</span>
        </div>

        {events.length === 0 ? (
          <div className="empty-state">
            <History size={24} />
            No safety events recorded yet.
          </div>
        ) : (
          events.map((event) => {
            const type = String(event.type || "");

            return (
              <div className="event-row" key={event.id}>
                <div
                  className={`event-icon ${type
                    .toLowerCase()
                    .replace(/\s+/g, "-")}`}
                >
                  {type === "CRITICAL" ? (
                    <AlertTriangle size={19} />
                  ) : type === "WARNING" ? (
                    <AlertCircle size={19} />
                  ) : (
                    <CheckCircle size={19} />
                  )}
                </div>

                <div className="event-info">
                  <strong>{event.message}</strong>
                  <span>{event.time}</span>
                </div>

                <div className="event-level">{fmt(event.gasLevel, " ADC")}</div>

                <div className="event-action">{event.action || "-"}</div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const renderNotifications = () => (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="eyebrow">ALERT CENTER</div>
          <h1>Notifications</h1>
          <p>Safety alerts and system messages.</p>
        </div>

        <Bell size={25} />
      </div>

      <div className="notification-page">
        {notifications.length === 0 ? (
          <div className="empty-state">
            <Bell size={24} />
            No notifications available.
          </div>
        ) : (
          notifications.map((notification) => (
            <NotificationItem
              key={notification.id}
              notification={notification}
            />
          ))
        )}
      </div>
    </div>
  );

  const renderSettings = () => (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="eyebrow">SYSTEM CONFIGURATION</div>
          <h1>Settings</h1>
          <p>SmartGas safety system configuration.</p>
        </div>

        <Settings size={25} />
      </div>

      <div className="settings-card">
        <SettingRow
          icon={<ShieldCheck />}
          title="Automatic Shutoff"
          description="The device closes the valve at the warning level and reopens it automatically once the air is safe again, even with no dashboard open."
          value="ENABLED"
        />

        <SettingRow
          icon={<Brain />}
          title="Leak Prediction"
          description="Analyze recent gas trends and estimate possible leak conditions."
          value="ENABLED"
        />

        <SettingRow
          icon={<Wifi />}
          title="Firebase Synchronization"
          description="Synchronize device readings, valve state and safety events."
          value={connectionStatus === "Connected" ? "ONLINE" : "OFFLINE"}
        />

        <SettingRow
          icon={<SlidersHorizontal />}
          title="Warning Threshold"
          description="Gas level at which the valve is closed automatically."
          value={`${WARNING_THRESHOLD} ADC`}
        />

        <SettingRow
          icon={<AlertTriangle />}
          title="Critical Threshold"
          description="Gas level at which the red LED and buzzer turn on."
          value={`${CRITICAL_THRESHOLD} ADC`}
        />

        <SettingRow
          icon={<Cpu />}
          title="Current Device"
          description="Connected ESP32 gas safety device."
          value={DEVICE_ID}
        />

        <SettingRow
          icon={<CircleGauge />}
          title="Operating Mode"
          description="Automatic monitoring and safety response mode."
          value={systemMode}
        />
      </div>
    </div>
  );

  const renderPage = () => {
    switch (activePage) {
      case "Analytics":
        return renderReports();
      case "Past Events":
        return renderEvents();
      case "Notifications":
        return renderNotifications();
      case "Settings":
        return renderSettings();
      case "Dashboard":
      default:
        return renderDashboard();
    }
  };

  /*
   * ==================================================
   * MAIN UI
   * ==================================================
   */

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <ShieldCheck size={28} />
          </div>

          <div>
            <h2>SmartGas</h2>
            <span>Safety System</span>
          </div>
        </div>

        <nav>
          <NavButton
            icon={<Home size={20} />}
            label="Dashboard"
            active={activePage === "Dashboard"}
            onClick={() => setActivePage("Dashboard")}
          />

          <NavButton
            icon={<BarChart3 size={20} />}
            label="Analytics"
            active={activePage === "Analytics"}
            onClick={() => setActivePage("Analytics")}
          />

          <NavButton
            icon={<History size={20} />}
            label="Past Events"
            active={activePage === "Past Events"}
            onClick={() => setActivePage("Past Events")}
          />

          <NavButton
            icon={<Bell size={20} />}
            label="Notifications"
            active={activePage === "Notifications"}
            count={notifications.length}
            onClick={() => setActivePage("Notifications")}
          />

          <NavButton
            icon={<Settings size={20} />}
            label="Settings"
            active={activePage === "Settings"}
            onClick={() => setActivePage("Settings")}
          />
        </nav>

        <div className="sidebar-footer">
          <div className="device-status">
            <span
              className="status-dot"
              style={
                deviceOnline ? undefined : { background: "#ef4444" }
              }
            />

            <div>
              <strong>
                {deviceOnline ? "Device Online" : "Device Offline"}
              </strong>
              <small>{DEVICE_ID}</small>
            </div>
          </div>

          <div className="sidebar-user">
            <div className="user-avatar">
              <User size={18} />
            </div>

            <div>
              <strong>{isAdmin ? "Admin" : "Viewer"}</strong>
              <small>
                {isAdmin ? "System Controller" : "View-only access"}
              </small>
            </div>
          </div>

          {isAdmin ? (
            <button
              className="icon-button"
              onClick={handleLogout}
              style={{ marginTop: 8, width: "100%", gap: 6 }}
            >
              <LogOut size={16} />
              Sign out
            </button>
          ) : (
            <button
              className="icon-button"
              onClick={() => setShowLogin(true)}
              style={{ marginTop: 8, width: "100%", gap: 6 }}
            >
              <LogIn size={16} />
              Admin login
            </button>
          )}
        </div>
      </aside>

      <main className="main-content">
        {renderPage()}

        <footer>
          <span>SmartGas Safety System</span>

          <span>
            <Lock size={14} />
            Secure Monitoring
          </span>
        </footer>
      </main>

      {/* ADMIN LOGIN MODAL (optional, only for valve control) */}
      {showLogin && (
        <div
          onClick={() => setShowLogin(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15,23,42,0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
          }}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleLogin}
            style={{
              background: "#fff",
              color: "#0f172a",
              padding: 28,
              borderRadius: 16,
              width: 340,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <h2 style={{ margin: 0 }}>Admin login</h2>

            <input
              type="email"
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="username"
              style={{ padding: 10, borderRadius: 8, border: "1px solid #cbd5e1" }}
            />

            <input
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
              style={{ padding: 10, borderRadius: 8, border: "1px solid #cbd5e1" }}
            />

            {loginError && (
              <span style={{ color: "#dc2626", fontSize: 14 }}>
                {loginError}
              </span>
            )}

            <button
              type="submit"
              disabled={loginBusy}
              style={{
                padding: 10,
                borderRadius: 8,
                border: "none",
                background: "#2563eb",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              {loginBusy ? "Signing in..." : "Sign in"}
            </button>

            <button
              type="button"
              onClick={() => setShowLogin(false)}
              style={{
                padding: 8,
                borderRadius: 8,
                border: "1px solid #cbd5e1",
                background: "transparent",
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/* ================================================== */
/* SMALL COMPONENTS (defined outside, so they are     */
/* never remounted)                                   */
/* ================================================== */

function SensorCard({ icon, title, value, type, extra }) {
  return (
    <div className="sensor-card">
      <div className={`sensor-icon ${type}`}>{icon}</div>

      <div>
        <span>{title}</span>
        <strong>{value}</strong>
      </div>

      {extra}
    </div>
  );
}

function PredictionStat({ label, value }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function NavButton({ icon, label, active, count, onClick }) {
  return (
    <button className={active ? "active" : ""} onClick={onClick}>
      {icon}
      <span>{label}</span>

      {count > 0 && <span className="notification-count">{count}</span>}
    </button>
  );
}

function AnalyticsCard({ icon, title, value, description, className }) {
  return (
    <div className={`analytics-card ${className}`}>
      <div className="analytics-icon">{icon}</div>

      <div className="analytics-card-content">
        <span>{title}</span>
        <h2>{value}</h2>
        <p>{description}</p>
      </div>
    </div>
  );
}

function DistributionRow({ label, count, total, className }) {
  const percentage = total > 0 ? Math.round((count / total) * 100) : 0;

  return (
    <div className="distribution-row">
      <div className="distribution-label">
        <span className={`distribution-dot ${className}`} />
        <strong>{label}</strong>
        <small>{count} readings</small>
      </div>

      <div className="distribution-bar">
        <div className={className} style={{ width: `${percentage}%` }} />
      </div>

      <strong className="distribution-percent">{percentage}%</strong>
    </div>
  );
}

function HealthItem({ icon, title, value, status }) {
  return (
    <div className="health-item">
      <div className="health-icon">{icon}</div>

      <div className="health-info">
        <span>{title}</span>
        <strong>{value}</strong>
      </div>

      <div className="health-status">
        <span className="status-dot" />
        {status}
      </div>
    </div>
  );
}

function NotificationItem({ notification }) {
  return (
    <div className={`notification-item ${notification.type}`}>
      <div className="notification-icon">
        {notification.type === "critical" ? (
          <AlertTriangle size={20} />
        ) : notification.type === "warning" ? (
          <AlertCircle size={20} />
        ) : (
          <CheckCircle size={20} />
        )}
      </div>

      <div>
        <strong>{notification.message}</strong>
        <span>{notification.time.toLocaleTimeString()}</span>
      </div>
    </div>
  );
}

function SettingRow({ icon, title, description, value }) {
  return (
    <div className="setting-row">
      <div className="setting-icon">{icon}</div>

      <div className="setting-info">
        <strong>{title}</strong>
        <p>{description}</p>
      </div>

      <div className="setting-value">{value}</div>
    </div>
  );
}

function App() {
  return <DashboardApp />;
}

export default App;