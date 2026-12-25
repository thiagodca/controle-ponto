import React, { useState, useEffect, useRef } from 'react';
import { Clock, Users, FileText, LogOut, LogIn, UserPlus, Edit2, Trash2, Save, X, Plus, Search, Download, MapPin, AlertTriangle, Wrench, Stethoscope, PartyPopper, Palmtree, Home, CalendarClock, Eye, EyeOff, HandCoins, ClipboardList, CheckCircle2, XCircle, Hourglass, Lock, Unlock, ShieldCheck, Mail, Copy, Check, MessageCircle } from 'lucide-react';
import { MapContainer, TileLayer, Marker } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { montarMensagemWhatsapp } from './lib/mensagemWhatsapp.js';
import { JORNADA_DIARIA_HORAS, getDayMetrics, formatHoras, getDiaSemana, calcularInconsistencias } from './lib/pontoCalc.js';

// Identificador de versão — usado para confirmar visualmente qual versão do código está rodando
const APP_VERSION = 'v7.17-carregamento-paralelo';

// Ícone customizado do marcador (evita o bug clássico do Leaflet + Vite com os
// ícones padrão, que não carregam corretamente após o build).
const marcadorIcon = L.divIcon({
  html: '<div style="font-size: 36px; line-height: 1; transform: translateY(-8px);">📍</div>',
  className: '',
  iconSize: [36, 36],
  iconAnchor: [18, 36],
});

// Configuração do banco de dados (Supabase)
const SUPABASE_URL = 'https://rnabihjpvnvyrvpwpyjv.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Mm_lgPs-Zvni1xmdNEvZxA_ZlmbXYHN';

// Função auxiliar para chamadas à API REST do Supabase (PostgREST)
const supabaseRequest = async (table, method = 'GET', { query = '', body = null } = {}) => {
  const url = `${SUPABASE_URL}/rest/v1/${table}${query}`;
  const headers = {
    'apikey': SUPABASE_KEY,
    'Authorization': `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
  };
  if (method !== 'GET' && method !== 'DELETE') {
    headers['Prefer'] = 'return=representation';
  }
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Banco de dados (${method} ${table}) falhou: ${response.status} — ${errorText}`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
};

// ===== Suporte a modo offline =====
// Chaves usadas no localStorage do dispositivo. O sufixo "_v1" existe para
// facilitar uma futura migração de formato sem quebrar dados já salvos.
const SESSION_STORAGE_KEY = 'ponto_session_v1';
const DEEPLINK_CORRIGIR_KEY = 'ponto_deeplink_corrigir_v1';

// Link enviado pelo admin (ex.: https://app/?corrigir=2026-10-22). Lê a data,
// guarda na sessão (sobrevive a um recarregamento antes do login) e limpa o
// parâmetro da barra de endereço.
const lerLinkCorrecaoDaUrl = () => {
  try {
    const params = new URLSearchParams(window.location.search);
    const data = params.get('corrigir');
    if (data && /^\d{4}-\d{2}-\d{2}$/.test(data)) {
      sessionStorage.setItem(DEEPLINK_CORRIGIR_KEY, data);
      params.delete('corrigir');
      const resto = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (resto ? `?${resto}` : '') + window.location.hash);
      return data;
    }
    return sessionStorage.getItem(DEEPLINK_CORRIGIR_KEY) || null;
  } catch (e) {
    return null;
  }
};
const SNAPSHOT_STORAGE_KEY = 'ponto_data_snapshot_v1';
const OFFLINE_QUEUE_STORAGE_KEY = 'ponto_offline_queue_v1';
const OFFLINE_CREDENTIALS_STORAGE_KEY = 'ponto_offline_credentials_v1';
// Depois desse número de dias sem um login online neste aparelho, o login
// offline deixa de funcionar — o usuário precisa se conectar uma vez para
// "renovar" a credencial salva. Isso limita a janela de risco caso uma
// senha seja trocada/revogada pelo admin enquanto o funcionário está offline.
const OFFLINE_CREDENTIAL_TTL_DIAS = 14;

const loadFromLocalStorage = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    console.warn(`Não foi possível ler "${key}" do armazenamento local:`, error.message);
    return fallback;
  }
};

const saveToLocalStorage = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Provavelmente localStorage cheio ou bloqueado (modo anônimo/privado).
    // Não bloqueia o app — só significa que o recurso offline fica limitado.
    console.warn(`Não foi possível salvar "${key}" no armazenamento local:`, error.message);
  }
};

const removeFromLocalStorage = (key) => {
  try {
    localStorage.removeItem(key);
  } catch { /* ignora */ }
};

// ----- Hash de senha para login offline -----
// A senha NUNCA é guardada em texto puro no aparelho — só um hash SHA-256
// com salt aleatório, calculado pela própria Web Crypto API do navegador
// (não depende de nenhuma lib externa, funciona em qualquer navegador
// moderno servido por HTTPS, incluindo o PWA instalado no celular).
const gerarSaltAleatorio = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
};

const calcularHash = async (texto, saltHex) => {
  const encoder = new TextEncoder();
  const dados = encoder.encode(`${saltHex}:${texto}`);
  const hashBuffer = await crypto.subtle.digest('SHA-256', dados);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
};

// Chamado depois de todo login online bem-sucedido: guarda (ou renova) o
// hash da senha deste usuário neste aparelho, para permitir login offline
// depois. Substitui qualquer credencial anterior salva para o mesmo e-mail.
const salvarCredencialOffline = async (email, senha, userId) => {
  try {
    const salt = gerarSaltAleatorio();
    const hash = await calcularHash(senha, salt);
    const listaAtual = loadFromLocalStorage(OFFLINE_CREDENTIALS_STORAGE_KEY, []);
    const semEstaConta = listaAtual.filter(c => c.email !== email);
    saveToLocalStorage(OFFLINE_CREDENTIALS_STORAGE_KEY, [
      ...semEstaConta,
      { email, salt, hash, userId, cachedAt: new Date().toISOString() },
    ]);
  } catch (error) {
    console.warn('Não foi possível salvar a credencial offline:', error.message);
  }
};

// Remove a credencial offline salva para um e-mail (usado no logout, para
// não deixar login offline disponível depois que o usuário saiu de propósito).
const removerCredencialOffline = (email) => {
  const listaAtual = loadFromLocalStorage(OFFLINE_CREDENTIALS_STORAGE_KEY, []);
  saveToLocalStorage(OFFLINE_CREDENTIALS_STORAGE_KEY, listaAtual.filter(c => c.email !== email));
};

// Tenta autenticar localmente, sem rede, comparando o hash da senha digitada
// com o hash salvo no aparelho. Retorna { ok, user? , motivo? }.
const tentarLoginOffline = async (email, senha, usersEmMemoria) => {
  const listaAtual = loadFromLocalStorage(OFFLINE_CREDENTIALS_STORAGE_KEY, []);
  const credencial = listaAtual.find(c => c.email === email);
  if (!credencial) return { ok: false, motivo: 'sem-credencial' };

  const diasDesdeCache = (Date.now() - new Date(credencial.cachedAt).getTime()) / 86400000;
  if (diasDesdeCache > OFFLINE_CREDENTIAL_TTL_DIAS) return { ok: false, motivo: 'expirada' };

  const hashDigitado = await calcularHash(senha, credencial.salt);
  if (hashDigitado !== credencial.hash) return { ok: false, motivo: 'senha-incorreta' };

  const snapshot = loadFromLocalStorage(SNAPSHOT_STORAGE_KEY, null);
  const listaUsuarios = (snapshot?.users?.length ? snapshot.users : usersEmMemoria) || [];
  const usuario = listaUsuarios.find(u => u.id === credencial.userId);
  if (!usuario) return { ok: false, motivo: 'usuario-nao-encontrado' };

  return { ok: true, user: usuario };
};

// Mantém o snapshot local (usado como fallback quando o app abre offline)
// em dia com pontos recém-registrados — tanto os que sincronizam na hora
// quanto os que vêm da fila offline mais tarde. Sem isso, um ponto batido
// e sincronizado com sucesso só entraria na cópia local no próximo
// carregamento completo (loadData), deixando uma janela em que um
// recarregamento offline "esqueceria" desse ponto para efeito de decidir
// se a próxima marcação é entrada ou saída.
const atualizarSnapshotComNovoRegistro = (novoRegistro) => {
  const snapshot = loadFromLocalStorage(SNAPSHOT_STORAGE_KEY, null);
  if (!snapshot) return; // ainda não existe nenhuma cópia local — nada a atualizar aqui
  saveToLocalStorage(SNAPSHOT_STORAGE_KEY, {
    ...snapshot,
    timeRecords: [...(snapshot.timeRecords || []), novoRegistro],
  });
};


// Nomes dos meses em português, usado nos modais que ficam fora dos blocos
// de tela que já declaram sua própria cópia local dessa lista.
const NOMES_MESES_MODAL = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const dbUserToApp = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  profile: u.profile,
  firstAccess: u.first_access,
});

const dbRecordToApp = (r) => ({
  id: r.id,
  userId: r.user_id,
  userName: r.user_name,
  date: r.date,
  time: r.time,
  datetime: r.datetime,
  type: r.type,
  latitude: r.latitude,
  longitude: r.longitude,
  address: r.address,
  manuallyAdjusted: r.manually_adjusted || false,
  adjustmentReason: r.adjustment_reason || null,
});

// Mapeia uma correção de inconsistência proposta pelo funcionário (linha da
// tabela correcoes_pendentes) para o formato usado no estado do app.
const dbCorrecaoToApp = (c) => ({
  id: c.id,
  userId: c.user_id,
  date: c.date,
  entrada: c.entrada,
  inicioIntervalo: c.inicio_intervalo,
  fimIntervalo: c.fim_intervalo,
  saida: c.saida,
  justification: c.justification,
  status: c.status, // 'pendente' | 'aprovado' | 'rejeitado'
  rejectionReason: c.rejection_reason,
  createdAt: c.created_at,
  resolvedAt: c.resolved_at,
});

// Mapeia um aceite de espelho do mês (tabela aceites_espelho) — a mera
// existência de uma linha para (userId, month, year) significa "mês travado".
const dbAceiteToApp = (a) => ({
  id: a.id,
  userId: a.user_id,
  month: a.month,
  year: a.year,
  acceptedAt: a.accepted_at,
});

// Mapeia uma reabertura de espelho já aceito (tabela reaberturas_espelho) —
// histórico/auditoria, uma linha por reabertura feita pelo admin.
const dbReaberturaToApp = (r) => ({
  id: r.id,
  userId: r.user_id,
  month: r.month,
  year: r.year,
  motivo: r.motivo,
  reopenedBy: r.reopened_by,
  reopenedByName: r.reopened_by_name,
  previousAcceptedAt: r.previous_accepted_at,
  createdAt: r.created_at,
});

// Obtém a localização atual do navegador (com timeout) e retorna coordenadas.
// Se a pessoa negar a permissão ou o dispositivo não suportar, retorna null
// em vez de travar o registro de ponto — a localização é um "extra", não deve
// impedir o funcionário de bater o ponto.
// Verifica o estado atual da permissão de geolocalização, sem disparar o
// pedido de permissão do navegador. Retorna 'granted', 'denied', 'prompt'
// (ainda não decidido) ou 'unknown' (navegador não suporta essa checagem).
const checkGeoPermission = async () => {
  if (!navigator.permissions || !navigator.permissions.query) return 'unknown';
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    return status.state;
  } catch {
    return 'unknown';
  }
};

const getCurrentPosition = () => {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({ position: null, errorReason: 'Navegador não suporta geolocalização' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          position: {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          },
          errorReason: null,
        });
      },
      (error) => {
        // Reporta o motivo exato da falha, para sabermos se foi permissão
        // negada, GPS indisponível, ou tempo esgotado.
        const motivos = {
          1: 'Permissão de localização negada',
          2: 'Localização indisponível no dispositivo',
          3: 'Tempo esgotado ao obter localização',
        };
        resolve({ position: null, errorReason: motivos[error.code] || 'Erro desconhecido de localização' });
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  });
};

// Converte coordenadas em um endereço legível usando o serviço gratuito
// Nominatim (OpenStreetMap). Se falhar, retorna null (não bloqueia o ponto).
const reverseGeocode = async (latitude, longitude) => {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`;
    const response = await fetch(url, {
      headers: { 'Accept-Language': 'pt-BR' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data.display_name || null;
  } catch (error) {
    console.warn('Não foi possível obter o endereço:', error.message);
    return null;
  }
};

const ControlePonto = () => {
  // Estado para autenticação. A sessão é restaurada do localStorage (ver
  // useEffect logo abaixo) para permitir abrir o app já logado mesmo sem
  // internet — sem isso, o funcionário ficaria travado na tela de login
  // (que depende do banco) toda vez que abrisse o app offline.
  const [currentUser, setCurrentUser] = useState(() => loadFromLocalStorage(SESSION_STORAGE_KEY, null));
  const [showLogin, setShowLogin] = useState(() => !loadFromLocalStorage(SESSION_STORAGE_KEY, null));
  const [showPasswordSetup, setShowPasswordSetup] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Estado de conexão e ponto offline. "isOnline" reflete os eventos
  // online/offline do navegador; "offlineQueue" guarda pontos batidos sem
  // internet, ainda não enviados ao Supabase (persistido no localStorage
  // para sobreviver a fechar o app/aba).
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [offlineQueue, setOfflineQueue] = useState(() => loadFromLocalStorage(OFFLINE_QUEUE_STORAGE_KEY, []));
  const [isSyncingOffline, setIsSyncingOffline] = useState(false);

  // Estado para navegação — se a sessão foi restaurada do localStorage,
  // já abre na tela principal do perfil (admin cai em "home", funcionário em "clock")
  const [activeView, setActiveView] = useState(() => {
    const sessao = loadFromLocalStorage(SESSION_STORAGE_KEY, null);
    if (!sessao) return 'clock';
    return sessao.profile === 'admin' ? 'home' : 'clock';
  });
  
  // Estado para usuários
  const [users, setUsers] = useState([]);
  const [editingUser, setEditingUser] = useState(null);
  const [newUser, setNewUser] = useState({ name: '', email: '', profile: 'employee' });
  const [showUserForm, setShowUserForm] = useState(false);
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userMenuOpenId, setUserMenuOpenId] = useState(null);
  const [confirmResetPasswordUser, setConfirmResetPasswordUser] = useState(null);
  const [resettingPassword, setResettingPassword] = useState(false);
  
  // Estado para registros de ponto
  const [timeRecords, setTimeRecords] = useState([]);
  const [holidays, setHolidays] = useState([]); // array de {date, description}
  const [medicalCertificates, setMedicalCertificates] = useState([]); // [{id, userId, date, hours, justification}]
  const [excusedHours, setExcusedHours] = useState([]); // [{id, userId, date, hours, justification}] — horas abonadas
  const [correcoesPendentes, setCorrecoesPendentes] = useState([]); // [{id, userId, date, entrada, inicioIntervalo, fimIntervalo, saida, justification, status, rejectionReason, createdAt, resolvedAt}] — correções de inconsistência propostas pelo funcionário, aguardando aprovação do admin
  const [aceitesEspelho, setAceitesEspelho] = useState([]); // [{id, userId, month, year, acceptedAt}] — presença de um registro = mês travado (aceito pelo funcionário)
  const [reaberturasEspelho, setReaberturasEspelho] = useState([]); // [{id, userId, month, year, motivo, reopenedBy, reopenedByName, previousAcceptedAt, createdAt}] — histórico de reaberturas de mês já aceito
  const [vacations, setVacations] = useState([]); // [{id, userId, userName, startDate, endDate}]
  const [overtimeAlerts, setOvertimeAlerts] = useState([]); // [{id, userId, userName, type, thresholdHours}]
  const [inconsistencyAlerts, setInconsistencyAlerts] = useState([]); // [{id, userId, userName, threshold}] — avisos por e-mail de inconsistências
  
  // Estado para relatório — mês e ano do relatório vêm pré-selecionados com o mês atual
  const nowParaDefaults = new Date();
  const [reportUser, setReportUser] = useState('');
  const [reportMonth, setReportMonth] = useState(String(nowParaDefaults.getMonth() + 1).padStart(2, '0'));
  const [reportYear, setReportYear] = useState(String(nowParaDefaults.getFullYear()));

  // Estado para a tela "Meu Ponto" (funcionário vendo o próprio espelho de ponto)
  const [myReportMonth, setMyReportMonth] = useState(String(nowParaDefaults.getMonth() + 1).padStart(2, '0'));
  const [myReportYear, setMyReportYear] = useState(String(nowParaDefaults.getFullYear()));

  // Estado para a tela de Inconsistências
  const [inconsistencyUser, setInconsistencyUser] = useState('');
  const [inconsistencyMonth, setInconsistencyMonth] = useState(String(nowParaDefaults.getMonth() + 1).padStart(2, '0'));
  const [inconsistencyYear, setInconsistencyYear] = useState(String(nowParaDefaults.getFullYear()));

  // Estado para o modal de resolução/ajuste de ponto (usado tanto na tela de
  // Inconsistências quanto na tela de Relatório, para qualquer dia)
  const [resolveModalOpen, setResolveModalOpen] = useState(false);
  const [resolveEhFeriado, setResolveEhFeriado] = useState(false);
  const [resolveOriginalDia, setResolveOriginalDia] = useState(null);
  const [resolveUserId, setResolveUserId] = useState('');
  const [resolveDate, setResolveDate] = useState('');
  const [resolveEntrada, setResolveEntrada] = useState('');
  const [resolveInicioIntervalo, setResolveInicioIntervalo] = useState('');
  const [resolveFimIntervalo, setResolveFimIntervalo] = useState('');
  const [resolveSaida, setResolveSaida] = useState('');
  const [resolveTemAtestado, setResolveTemAtestado] = useState(false);
  const [resolveAtestadoHoras, setResolveAtestadoHoras] = useState('');
  const [resolveTemAbono, setResolveTemAbono] = useState(false);
  const [resolveAbonoHoras, setResolveAbonoHoras] = useState('');
  const [resolveJustificativa, setResolveJustificativa] = useState('');
  const [resolveError, setResolveError] = useState('');
  const [resolveSaving, setResolveSaving] = useState(false);

  // Confirmação de exclusão dos lançamentos de ponto de um dia (a partir dos
  // cards do Relatório). Guarda { userId, userName, date, dateLabel }.
  const [confirmDeleteDia, setConfirmDeleteDia] = useState(null);
  const [deletingDia, setDeletingDia] = useState(false);

  // Controla qual card de dia está com o motivo do ajuste manual expandido
  // (toque no ícone da chave inglesa) — tooltip por hover não funciona em
  // touchscreen, então o motivo precisa ficar visível ao tocar/tap.
  const [expandedAdjustmentKey, setExpandedAdjustmentKey] = useState(null);

  // Estado para a tela "Minhas Pendências" (funcionário corrige as próprias
  // inconsistências de horário, ficando pendente de aprovação do admin)
  const [pendingMonth, setPendingMonth] = useState(String(nowParaDefaults.getMonth() + 1).padStart(2, '0'));
  const [pendingYear, setPendingYear] = useState(String(nowParaDefaults.getFullYear()));
  const [linkCorrecao, setLinkCorrecao] = useState(() => lerLinkCorrecaoDaUrl());
  const [mensagemCopiada, setMensagemCopiada] = useState(false);
  const [myCorrectionModalOpen, setMyCorrectionModalOpen] = useState(false);
  const [myCorrectionDate, setMyCorrectionDate] = useState('');
  const [myCorrectionOriginalDia, setMyCorrectionOriginalDia] = useState(null);
  const [myCorrectionEntrada, setMyCorrectionEntrada] = useState('');
  const [myCorrectionInicioIntervalo, setMyCorrectionInicioIntervalo] = useState('');
  const [myCorrectionFimIntervalo, setMyCorrectionFimIntervalo] = useState('');
  const [myCorrectionSaida, setMyCorrectionSaida] = useState('');
  const [myCorrectionJustificativa, setMyCorrectionJustificativa] = useState('');
  const [myCorrectionError, setMyCorrectionError] = useState('');
  const [myCorrectionSaving, setMyCorrectionSaving] = useState(false);
  const [myCorrectionExistente, setMyCorrectionExistente] = useState(null); // correção já enviada antes para este dia (ex: rejeitada), se houver

  // Estado do modal de rejeição de uma correção enviada pelo funcionário (admin)
  const [rejectingCorrecao, setRejectingCorrecao] = useState(null);
  const [rejectMotivo, setRejectMotivo] = useState('');
  const [rejectSaving, setRejectSaving] = useState(false);
  const [approvingCorrecaoId, setApprovingCorrecaoId] = useState(null);

  // Aceite do espelho do mês (funcionário) e reabertura (admin)
  const [acceptEspelhoSaving, setAcceptEspelhoSaving] = useState(false);
  const [confirmAcceptEspelho, setConfirmAcceptEspelho] = useState(false);
  const [reopeningEspelho, setReopeningEspelho] = useState(null); // { aceiteId, userId, userName, month, year, acceptedAt }
  const [reopenMotivo, setReopenMotivo] = useState('');
  const [reopenSaving, setReopenSaving] = useState(false);
  
  // Estado de carregamento inicial e mensagens de erro (inline, não usa alert)
  const [isLoading, setIsLoading] = useState(true);
  const [loginError, setLoginError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [clockMessage, setClockMessage] = useState(null);
  const [loadError, setLoadError] = useState('');

  const [storageAvailable, setStorageAvailable] = useState(true);

  // Carregar dados do Supabase ao montar
  useEffect(() => {
    loadData();
  }, []);

  // Corrige um bug real de mobile: quando o teclado abre na tela de login
  // (para digitar e-mail/senha), o navegador rola a página para manter o
  // campo visível. Essa posição de rolagem NÃO é resetada automaticamente
  // quando o React troca a tela (login → app principal, ou troca de aba),
  // fazendo a tela seguinte aparecer "pulada" para baixo, com o topo
  // (cabeçalho) escondido acima da área visível. Forçamos o topo aqui.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [showLogin, activeView]);

  const loadData = async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      // As consultas são independentes: rodam todas ao mesmo tempo (antes eram
      // uma após a outra, e o app levava vários segundos para carregar).
      const [
        usuarios, registros, feriadosDb, atestadosDb, abonosDb, correcoesDb,
        aceitesDb, reaberturasDb, feriasDb, alertasDb, alertasInconsBruto,
      ] = await Promise.all([
        supabaseRequest('usuarios', 'GET', { query: '?select=id,name,email,profile,first_access,created_at&order=created_at.asc' }),
        supabaseRequest('registros_ponto', 'GET', { query: '?select=*&order=datetime.asc' }),
        supabaseRequest('feriados', 'GET', { query: '?select=*' }),
        supabaseRequest('atestados', 'GET', { query: '?select=*' }),
        supabaseRequest('horas_abonadas', 'GET', { query: '?select=*' }),
        supabaseRequest('correcoes_pendentes', 'GET', { query: '?select=*&order=created_at.asc' }),
        supabaseRequest('aceites_espelho', 'GET', { query: '?select=*' }),
        supabaseRequest('reaberturas_espelho', 'GET', { query: '?select=*&order=created_at.desc' }),
        supabaseRequest('ferias', 'GET', { query: '?select=*' }),
        supabaseRequest('alertas_horas_extras', 'GET', { query: '?select=*' }),
        // Recurso novo: se a tabela ainda não existir no banco (SQL não
        // rodado), o app não pode parar de carregar — só fica sem o recurso.
        supabaseRequest('alertas_inconsistencia', 'GET', { query: '?select=*' }).catch((e) => {
          console.warn('Avisos de inconsistência indisponíveis (tabela ainda não criada?):', e.message);
          return [];
        }),
      ]);

      const usuariosMapeados = (usuarios || []).map(dbUserToApp);

      const registrosMapeados = (registros || []).map(dbRecordToApp);

      const holidaysMapeados = (feriadosDb || []).map(f => ({ date: f.date, description: f.description }));

      const atestadosMapeados = (atestadosDb || []).map(a => ({
        id: a.id, userId: a.user_id, date: a.date, hours: parseFloat(a.hours), justification: a.justification
      }));

      const abonosMapeados = (abonosDb || []).map(a => ({
        id: a.id, userId: a.user_id, date: a.date, hours: parseFloat(a.hours), justification: a.justification
      }));

      const correcoesMapeadas = (correcoesDb || []).map(dbCorrecaoToApp);

      const aceitesMapeados = (aceitesDb || []).map(dbAceiteToApp);

      const reaberturasMapeadas = (reaberturasDb || []).map(dbReaberturaToApp);

      const feriasMapeadas = (feriasDb || []).map(v => ({
        id: v.id,
        userId: v.user_id,
        userName: usuariosMapeados.find(u => u.id === v.user_id)?.name || '(usuário removido)',
        startDate: v.start_date,
        endDate: v.end_date,
      }));

      const overtimeAlertsMapeados = (alertasDb || []).map(a => ({
        id: a.id,
        userId: a.user_id,
        userName: usuariosMapeados.find(u => u.id === a.user_id)?.name || '(usuário removido)',
        type: a.type,
        thresholdHours: parseFloat(a.threshold_hours),
      }));

      const alertasInconsDb = alertasInconsBruto || [];
      const inconsistencyAlertsMapeados = alertasInconsDb.map(a => ({
        id: a.id,
        userId: a.user_id,
        userName: usuariosMapeados.find(u => u.id === a.user_id)?.name || '(usuário removido)',
        threshold: parseInt(a.threshold, 10),
      }));

      setUsers(usuariosMapeados);
      setTimeRecords(registrosMapeados);
      setHolidays(holidaysMapeados);
      setMedicalCertificates(atestadosMapeados);
      setExcusedHours(abonosMapeados);
      setCorrecoesPendentes(correcoesMapeadas);
      setAceitesEspelho(aceitesMapeados);
      setReaberturasEspelho(reaberturasMapeadas);
      setVacations(feriasMapeadas);
      setOvertimeAlerts(overtimeAlertsMapeados);
      setInconsistencyAlerts(inconsistencyAlertsMapeados);
      setStorageAvailable(true);

      // Guarda uma cópia local de tudo, para permitir abrir o app e bater
      // ponto mesmo sem internet mais tarde (ver "Ponto off-line").
      saveToLocalStorage(SNAPSHOT_STORAGE_KEY, {
        savedAt: new Date().toISOString(),
        users: usuariosMapeados,
        timeRecords: registrosMapeados,
        holidays: holidaysMapeados,
        medicalCertificates: atestadosMapeados,
        excusedHours: abonosMapeados,
        correcoesPendentes: correcoesMapeadas,
        aceitesEspelho: aceitesMapeados,
        reaberturasEspelho: reaberturasMapeadas,
        vacations: feriasMapeadas,
        overtimeAlerts: overtimeAlertsMapeados,
        inconsistencyAlerts: inconsistencyAlertsMapeados,
      });
    } catch (error) {
      console.error('Erro ao carregar dados do banco:', error);

      // Provavelmente estamos offline. Se já existe uma cópia local salva de
      // uma sincronização anterior, usa ela em vez de travar a tela — é o
      // que permite o app funcionar (com dados possivelmente um pouco
      // desatualizados) sem nenhuma conexão.
      const snapshot = loadFromLocalStorage(SNAPSHOT_STORAGE_KEY, null);
      if (snapshot) {
        setUsers(snapshot.users || []);
        setTimeRecords(snapshot.timeRecords || []);
        setHolidays(snapshot.holidays || []);
        setMedicalCertificates(snapshot.medicalCertificates || []);
        setExcusedHours(snapshot.excusedHours || []);
        setCorrecoesPendentes(snapshot.correcoesPendentes || []);
        setAceitesEspelho(snapshot.aceitesEspelho || []);
        setReaberturasEspelho(snapshot.reaberturasEspelho || []);
        setVacations(snapshot.vacations || []);
        setOvertimeAlerts(snapshot.overtimeAlerts || []);
        setInconsistencyAlerts(snapshot.inconsistencyAlerts || []);
        setStorageAvailable(true);
        setLoadError('');
      } else {
        setLoadError(error.message || 'Falha ao conectar com o banco de dados.');
        setStorageAvailable(false);
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Função de login
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const handleLogin = async () => {
    setLoginError('');
    const emailNormalizado = String(loginEmail || '').trim().toLowerCase();
    const senhaDigitada = String(loginPassword || '');

    if (!emailNormalizado || !senhaDigitada) {
      setLoginError('Preencha e-mail e senha.');
      return;
    }

    setIsLoggingIn(true);

    const efetuarLoginComUsuario = (user) => {
      setCurrentUser(user);
      saveToLocalStorage(SESSION_STORAGE_KEY, user);
      setShowLogin(false);
      setActiveView(user.profile === 'admin' ? 'home' : 'clock');
      setLoginEmail('');
      setLoginPassword('');
      // O carregamento inicial (loadData) só roda uma vez, quando o app é
      // aberto. Se o aparelho ficou parado na tela de login por um tempo
      // antes de alguém entrar, os dados em memória podem já estar
      // desatualizados — recarrega tudo de novo neste momento, pra garantir
      // que quem acabou de entrar já vê o estado mais recente.
      if (navigator.onLine) {
        loadData();
      }
    };

    const mensagemFalhaOffline = (motivo) => {
      if (motivo === 'expirada') {
        return 'Faz mais de 14 dias que você não entra com internet neste aparelho. Conecte-se uma vez para continuar entrando offline.';
      }
      if (motivo === 'sem-credencial') {
        return 'Sem conexão, e este aparelho ainda não tem um login salvo para este e-mail. É preciso se conectar à internet para o primeiro login.';
      }
      return 'E-mail ou senha incorretos.';
    };

    // Sem conexão: nem tenta o servidor (só perderia tempo até dar timeout)
    // — vai direto para a verificação local por hash.
    if (!navigator.onLine) {
      const resultadoOffline = await tentarLoginOffline(emailNormalizado, senhaDigitada, users);
      setIsLoggingIn(false);
      if (resultadoOffline.ok) {
        efetuarLoginComUsuario(resultadoOffline.user);
      } else {
        setLoginError(mensagemFalhaOffline(resultadoOffline.motivo));
      }
      return;
    }

    try {
      const resultado = await supabaseRequest('rpc/verify_login', 'POST', {
        body: { p_email: emailNormalizado, p_password: senhaDigitada }
      });

      const user = resultado && resultado[0]
        ? { id: resultado[0].id, name: resultado[0].name, email: resultado[0].email, profile: resultado[0].profile, firstAccess: resultado[0].first_access }
        : null;

      if (user) {
        if (user.firstAccess) {
          setLoginEmail(emailNormalizado);
          setShowPasswordSetup(true);
          setLoginPassword(''); // Limpa apenas a senha
        } else {
          // Login online OK: guarda/renova o hash local, para permitir
          // login offline neste mesmo aparelho depois.
          await salvarCredencialOffline(emailNormalizado, senhaDigitada, user.id);
          efetuarLoginComUsuario(user);
        }
      } else {
        setLoginError('E-mail ou senha incorretos. Verifique e tente novamente.');
      }
    } catch (error) {
      // A conexão pode ter caído bem na hora do login (navigator.onLine
      // pode acusar "online" mesmo sem internet de verdade). Antes de
      // desistir, tenta o fallback offline por hash local.
      console.warn('Login online falhou, tentando fallback offline:', error.message);
      const resultadoOffline = await tentarLoginOffline(emailNormalizado, senhaDigitada, users);
      if (resultadoOffline.ok) {
        efetuarLoginComUsuario(resultadoOffline.user);
      } else {
        setLoginError('Erro ao entrar (sem conexão com o servidor): ' + error.message);
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  // Função para configurar senha no primeiro acesso
  const handlePasswordSetup = async () => {
    setPasswordError('');
    try {
      if (newPassword !== confirmPassword) {
        setPasswordError('As senhas não coincidem!');
        return;
      }
      if (newPassword.length < 4) {
        setPasswordError('A senha deve ter pelo menos 4 caracteres!');
        return;
      }
      
      if (!loginEmail) {
        setPasswordError('E-mail não encontrado. Volte e faça login novamente.');
        setShowPasswordSetup(false);
        return;
      }
      
      const emailNormalizado = String(loginEmail).trim().toLowerCase();
      const userAtual = users.find(u => String(u.email || '').trim().toLowerCase() === emailNormalizado);
      
      if (!userAtual) {
        setPasswordError('Usuário não encontrado. Tente fazer login novamente.');
        return;
      }

      const atualizados = await supabaseRequest('usuarios', 'PATCH', {
        query: `?id=eq.${userAtual.id}&select=id,name,email,profile,first_access`,
        body: { password: newPassword, first_access: false }
      });
      const userAtualizado = dbUserToApp(atualizados[0]);

      setUsers(users.map(u => u.id === userAtualizado.id ? userAtualizado : u));
      setCurrentUser(userAtualizado);
      saveToLocalStorage(SESSION_STORAGE_KEY, userAtualizado);
      await salvarCredencialOffline(emailNormalizado, newPassword, userAtualizado.id);
      setShowPasswordSetup(false);
      setShowLogin(false);
      setActiveView(userAtualizado.profile === 'admin' ? 'home' : 'clock');
      setNewPassword('');
      setConfirmPassword('');
      setLoginEmail('');
    } catch (error) {
      console.error('Erro ao configurar senha:', error);
      setPasswordError('Erro ao salvar a nova senha: ' + error.message);
    }
  };

  // Função de logout
  const handleLogout = () => {
    // Sair de propósito também revoga o login offline salvo neste aparelho
    // — quem quiser voltar a usar offline precisa entrar de novo com internet.
    if (currentUser?.email) {
      removerCredencialOffline(String(currentUser.email).trim().toLowerCase());
    }
    setCurrentUser(null);
    removeFromLocalStorage(SESSION_STORAGE_KEY);
    setShowLogin(true);
    setActiveView('clock');
    setLoginError('');
    setPasswordError('');
  };

  // Backup manual: baixa um arquivo .json com todos os dados (usuários e registros).
  // Serve como cópia de segurança independente do armazenamento automático —
  // pode ser guardado ou enviado por WhatsApp/e-mail se algo der errado.
  const handleExportBackup = () => {
    try {
      const backup = {
        exportedAt: new Date().toISOString(),
        users,
        timeRecords
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dataHoje = new Date().toISOString().split('T')[0];
      a.href = url;
      a.download = `backup-controle-ponto-${dataHoje}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Erro ao exportar backup:', error);
      alert('Não foi possível gerar o arquivo de backup.');
    }
  };

  // Restaura dados a partir de um arquivo .json exportado anteriormente,
  // recriando os registros no banco de dados (Supabase).
  const handleImportBackup = (event) => {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const backup = JSON.parse(e.target.result);
        if (!Array.isArray(backup.users)) {
          throw new Error('Arquivo inválido: não contém uma lista de usuários.');
        }
        if (!window.confirm(`Importar este backup vai ADICIONAR estes dados ao banco atual (não apaga o que já existe).\n\nUsuários no arquivo: ${backup.users.length}\nRegistros no arquivo: ${(backup.timeRecords || []).length}\nData do backup: ${backup.exportedAt ? new Date(backup.exportedAt).toLocaleString('pt-BR') : 'desconhecida'}\n\nDeseja continuar?`)) {
          return;
        }
        alert('Importação de backup para o banco de dados ainda não está disponível nesta versão. Use "Novo Usuário" para recadastrar manualmente, se necessário.');
      } catch (error) {
        console.error('Erro ao importar backup:', error);
        alert('Não foi possível importar o arquivo: ' + error.message);
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  // Funções para gerenciamento de usuários
  const handleAddUser = async () => {
    if (!newUser.name || !newUser.email) {
      alert('Preencha todos os campos!');
      return;
    }
    
    if (users.find(u => u.email.toLowerCase() === newUser.email.toLowerCase())) {
      alert('Este e-mail já está cadastrado!');
      return;
    }

    try {
      const inseridos = await supabaseRequest('usuarios', 'POST', {
        query: '?select=id,name,email,profile,first_access',
        body: {
          name: newUser.name,
          email: newUser.email.trim().toLowerCase(),
          password: '123456',
          profile: newUser.profile,
          first_access: true,
        }
      });
      const novoUsuario = dbUserToApp(inseridos[0]);
      setUsers([...users, novoUsuario]);
      setNewUser({ name: '', email: '', profile: 'employee' });
      setShowUserForm(false);
      alert('Usuário cadastrado com sucesso! Senha padrão: 123456');
    } catch (error) {
      console.error('Erro ao cadastrar usuário:', error);
      alert('Não foi possível cadastrar o usuário: ' + error.message);
    }
  };

  const handleEditUser = (user) => {
    setEditingUser({ ...user });
  };

  const handleSaveEdit = async () => {
    try {
      const atualizados = await supabaseRequest('usuarios', 'PATCH', {
        query: `?id=eq.${editingUser.id}&select=id,name,email,profile,first_access`,
        body: {
          name: editingUser.name,
          email: editingUser.email.trim().toLowerCase(),
          profile: editingUser.profile,
        }
      });
      const userAtualizado = dbUserToApp(atualizados[0]);
      setUsers(users.map(u => u.id === userAtualizado.id ? userAtualizado : u));
      setEditingUser(null);
    } catch (error) {
      console.error('Erro ao salvar edição:', error);
      alert('Não foi possível salvar a edição: ' + error.message);
    }
  };

  const handleDeleteUser = async (id) => {
    const userParaExcluir = users.find(u => u.id === id);
    if (userParaExcluir && userParaExcluir.email === 'admin@admin.com') {
      alert('Não é possível excluir o administrador padrão!');
      return;
    }
    if (window.confirm('Tem certeza que deseja excluir este usuário?')) {
      try {
        await supabaseRequest('usuarios', 'DELETE', { query: `?id=eq.${id}` });
        setUsers(users.filter(u => u.id !== id));
      } catch (error) {
        console.error('Erro ao excluir usuário:', error);
        alert('Não foi possível excluir o usuário: ' + error.message);
      }
    }
  };

  // Reseta a senha do usuário para o padrão e marca como primeiro acesso,
  // forçando a criação de uma nova senha no próximo login.
  // Executa de fato o reset de senha (chamado a partir do modal de confirmação
  // em tela, sem depender de window.confirm — que se mostrou pouco confiável).
  const handleResetPassword = async () => {
    if (!confirmResetPasswordUser) return;
    setResettingPassword(true);
    try {
      const atualizados = await supabaseRequest('usuarios', 'PATCH', {
        query: `?id=eq.${confirmResetPasswordUser.id}&select=id,name,email,profile,first_access`,
        body: { password: '123456', first_access: true }
      });
      const userAtualizado = dbUserToApp(atualizados[0]);
      setUsers(users.map(u => u.id === userAtualizado.id ? userAtualizado : u));
      setConfirmResetPasswordUser(null);
    } catch (error) {
      console.error('Erro ao resetar senha:', error);
      alert('Não foi possível resetar a senha: ' + error.message);
    } finally {
      setResettingPassword(false);
    }
  };

  // Fluxo de registro de ponto com confirmação por mapa
  const [clockModalOpen, setClockModalOpen] = useState(false);
  // status: 'checking-permission' | 'permission-denied' | 'loading-location' | 'geocoding' | 'ready' | 'error'
  const [clockModalStatus, setClockModalStatus] = useState('checking-permission');
  const [clockModalPosition, setClockModalPosition] = useState(null);
  const [clockModalAddress, setClockModalAddress] = useState(null);
  const [clockModalErrorMsg, setClockModalErrorMsg] = useState('');
  const [isConfirmingClockIn, setIsConfirmingClockIn] = useState(false);
  // Trava contra clique duplo/reenvio: usa useRef (não state) de propósito,
  // porque precisa valer IMEDIATAMENTE, sem esperar o próximo render — um
  // state comum poderia deixar uma janela de corrida se o usuário tocar em
  // "Registrar Ponto" de novo enquanto o envio anterior ainda está no ar
  // (ex: conexão lenta), fazendo os dois cliques calcularem "entrada" ao
  // mesmo tempo achando que são o primeiro do dia.
  const punchInFlightRef = useRef(false);

  // Ao tocar em "Registrar Ponto": abre o modal e começa o processo de obter
  // a localização. O registro só é efetivado quando o usuário confirmar,
  // depois do mapa ter carregado — nunca automaticamente.
  const handleOpenClockModal = async () => {
    if (punchInFlightRef.current) return; // já tem um ponto sendo enviado — ignora
    setClockModalOpen(true);
    setClockModalPosition(null);
    setClockModalAddress(null);
    setClockModalErrorMsg('');
    setClockModalStatus('checking-permission');

    if (currentUser) {
      const hoje = new Date();
      const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
      const feriasHoje = getVacationForDate(currentUser.id, hojeStr);
      if (feriasHoje) {
        setClockModalErrorMsg(`Você está de férias até ${formatDate(feriasHoje.endDate)}. Não é possível registrar ponto durante as férias.`);
        setClockModalStatus('ferias');
        return;
      }
    }

    const permissao = await checkGeoPermission();
    if (permissao === 'denied') {
      setClockModalStatus('permission-denied');
      return;
    }

    setClockModalStatus('loading-location');
    const { position, errorReason } = await getCurrentPosition();
    if (!position) {
      setClockModalErrorMsg(errorReason || 'Não foi possível obter sua localização.');
      setClockModalStatus(errorReason === 'Permissão de localização negada' ? 'permission-denied' : 'error');
      return;
    }

    setClockModalPosition(position);

    if (!navigator.onLine) {
      // Sem conexão: não adianta tentar o Nominatim (vai só demorar até
      // falhar). Segue direto para a confirmação, só com as coordenadas.
      setClockModalAddress(null);
      setClockModalStatus('ready');
      return;
    }

    setClockModalStatus('geocoding');
    const endereco = await reverseGeocode(position.latitude, position.longitude);
    setClockModalAddress(endereco);
    setClockModalStatus('ready');
  };

  // Guarda um ponto localmente quando não há como enviar ao Supabase agora
  // (sem internet, ou a conexão caiu bem na hora de enviar). O localId
  // evita duplicar o registro se a sincronização for tentada mais de uma vez.
  const enqueueOfflinePunch = (registro) => {
    const item = { ...registro, localId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 9)}` };
    const filaAtual = loadFromLocalStorage(OFFLINE_QUEUE_STORAGE_KEY, []);
    const novaFila = [...filaAtual, item];
    setOfflineQueue(novaFila);
    saveToLocalStorage(OFFLINE_QUEUE_STORAGE_KEY, novaFila);
    return item;
  };

  // Envia a fila de pontos offline para o Supabase, um por vez, na ordem em
  // que foram batidos. Se algum falhar (provavelmente a conexão caiu de
  // novo no meio do processo), para por ali — os restantes continuam na
  // fila e a sincronização é tentada de novo mais tarde, sem duplicar nada.
  // Mesma lógica de trava por useRef do punchInFlightRef: evita que os dois
  // gatilhos de sincronização (evento 'online' + verificação a cada 30s)
  // rodem ao mesmo tempo, o que também poderia duplicar/atropelar o cálculo
  // de tipo entrada/saída se dois pontos da fila fossem enviados em paralelo.
  const syncInFlightRef = useRef(false);

  const syncOfflineQueue = async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;

    const fila = loadFromLocalStorage(OFFLINE_QUEUE_STORAGE_KEY, []);
    if (fila.length === 0) {
      syncInFlightRef.current = false;
      return;
    }

    setIsSyncingOffline(true);
    const idsEnviados = [];

    for (const item of fila) {
      try {
        let address = item.address;
        if (!address && navigator.onLine) {
          address = await reverseGeocode(item.latitude, item.longitude);
        }
        const inseridos = await supabaseRequest('registros_ponto', 'POST', {
          body: {
            user_id: item.userId,
            user_name: item.userName,
            date: item.date,
            time: item.time,
            datetime: item.datetime,
            type: item.type,
            latitude: item.latitude,
            longitude: item.longitude,
            address,
          }
        });
        idsEnviados.push(item.localId);
        const novoRegistro = dbRecordToApp(inseridos[0]);
        setTimeRecords(prev => [...prev, novoRegistro]);
        atualizarSnapshotComNovoRegistro(novoRegistro);
      } catch (error) {
        console.warn('Falha ao sincronizar ponto offline, tenta de novo mais tarde:', error.message);
        break; // preserva a ordem: interrompe e tenta tudo de novo depois
      }
    }

    if (idsEnviados.length > 0) {
      const filaRestante = fila.filter(item => !idsEnviados.includes(item.localId));
      setOfflineQueue(filaRestante);
      saveToLocalStorage(OFFLINE_QUEUE_STORAGE_KEY, filaRestante);
    }

    setIsSyncingOffline(false);
    syncInFlightRef.current = false;
  };

  // Detecta quando a conexão volta/cai, para atualizar o indicador visual e
  // disparar a sincronização automaticamente.
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Sincroniza assim que a conexão volta...
  useEffect(() => {
    if (isOnline && offlineQueue.length > 0 && !isSyncingOffline) {
      syncOfflineQueue();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline]);

  // ...e também tenta periodicamente, como reforço — o evento "online" do
  // navegador nem sempre dispara de forma confiável em todos os aparelhos.
  useEffect(() => {
    const intervalo = setInterval(() => {
      if (offlineQueue.length > 0 && !isSyncingOffline) {
        syncOfflineQueue();
      }
    }, 30000);
    return () => clearInterval(intervalo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offlineQueue.length, isSyncingOffline]);

  const handleCloseClockModal = () => {
    setClockModalOpen(false);
    setClockModalStatus('checking-permission');
    setClockModalPosition(null);
    setClockModalAddress(null);
    setClockModalErrorMsg('');
  };

  // Executa de fato o registro do ponto — só é chamado depois que o usuário
  // confirma no modal, com o mapa (ou as coordenadas, se offline) já prontos.
  const handleConfirmClockIn = async () => {
    if (!currentUser || !clockModalPosition) return;
    if (punchInFlightRef.current) return; // proteção extra contra duplo clique no botão do modal
    punchInFlightRef.current = true;
    setIsConfirmingClockIn(true);

    const now = new Date();
    const today = now.toISOString().split('T')[0];
    // Conta tanto os registros já sincronizados quanto os que estão na fila
    // offline de hoje, para saber corretamente se a próxima marcação é
    // entrada ou saída mesmo sem conexão.
    //
    // IMPORTANTE: a fila offline é lida direto do localStorage (não do
    // estado `offlineQueue` do React) porque é a única fonte 100% confiável
    // aqui — se a página recarregar entre duas marcações offline (comum no
    // Safari ao sair do app pra ativar o modo avião e voltar), o estado em
    // memória é reconstruído do zero e pode, em teoria, ficar um instante
    // dessincronizado; o localStorage nunca fica.
    const todaySynced = timeRecords.filter(r => r.userId === currentUser.id && r.date === today);
    const filaOfflineAtual = loadFromLocalStorage(OFFLINE_QUEUE_STORAGE_KEY, []);
    const todayQueued = filaOfflineAtual.filter(r => r.userId === currentUser.id && r.date === today);
    const type = (todaySynced.length + todayQueued.length) % 2 === 0 ? 'entrada' : 'saída';

    const registroBase = {
      userId: currentUser.id,
      userName: currentUser.name,
      date: today,
      time: now.toTimeString().split(' ')[0],
      datetime: now.toISOString(),
      type,
      latitude: clockModalPosition.latitude,
      longitude: clockModalPosition.longitude,
      address: clockModalAddress,
    };

    if (!navigator.onLine) {
      enqueueOfflinePunch(registroBase);
      setClockMessage({ text: `📵 Ponto registrado offline: ${type.toUpperCase()} às ${registroBase.time}. Será sincronizado quando a internet voltar.`, error: false });
      handleCloseClockModal();
      setIsConfirmingClockIn(false);
      punchInFlightRef.current = false;
      setTimeout(() => setClockMessage(null), 6000);
      return;
    }

    try {
      const inseridos = await supabaseRequest('registros_ponto', 'POST', {
        body: {
          user_id: registroBase.userId,
          user_name: registroBase.userName,
          date: registroBase.date,
          time: registroBase.time,
          datetime: registroBase.datetime,
          type: registroBase.type,
          latitude: registroBase.latitude,
          longitude: registroBase.longitude,
          address: registroBase.address,
        }
      });
      const novoRegistro = dbRecordToApp(inseridos[0]);
      setTimeRecords([...timeRecords, novoRegistro]);
      atualizarSnapshotComNovoRegistro(novoRegistro);
      const avisoEndereco = clockModalAddress ? '' : ' (endereço não identificado)';
      setClockMessage({ text: `Ponto registrado: ${type.toUpperCase()} às ${novoRegistro.time}${avisoEndereco}`, error: false });
      handleCloseClockModal();
    } catch (error) {
      // A conexão provavelmente caiu bem na hora de enviar (diferente de um
      // erro real do servidor). Em vez de bloquear o funcionário, guarda
      // localmente e sincroniza depois — mesmo comportamento do offline.
      console.warn('Falha ao enviar o ponto (guardando para sincronizar depois):', error.message);
      enqueueOfflinePunch(registroBase);
      setClockMessage({ text: `📵 Sem conexão no envio. Ponto registrado offline: ${type.toUpperCase()} às ${registroBase.time}. Será sincronizado automaticamente.`, error: false });
      handleCloseClockModal();
    } finally {
      setIsConfirmingClockIn(false);
      punchInFlightRef.current = false;
    }

    setTimeout(() => setClockMessage(null), 6000);
  };

  const formatHoraCurta = (timeStr) => timeStr ? timeStr.substring(0, 5) : '—';

  // Função para gerar relatório: uma linha para cada dia do mês/ano selecionado
  const generateReportFor = (userId, mesStr, anoStr) => {
    if (!userId || !mesStr || !anoStr) return null;

    const user = users.find(u => u.id === userId);
    const userRecords = timeRecords.filter(r => r.userId === userId);
    const userAtestados = medicalCertificates.filter(a => a.userId === userId);
    const atestadoPorData = Object.fromEntries(userAtestados.map(a => [a.date, a]));
    const userAbonos = excusedHours.filter(a => a.userId === userId);
    const abonoPorData = Object.fromEntries(userAbonos.map(a => [a.date, a]));
    const feriadoPorData = Object.fromEntries(holidays.map(h => [h.date, h]));

    const ano = parseInt(anoStr);
    const mes = parseInt(mesStr); // 1-12
    const diasNoMes = new Date(ano, mes, 0).getDate();

    const hoje = new Date();
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;

    const dias = [];
    for (let dia = 1; dia <= diasNoMes; dia++) {
      const dateStr = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
      if (dateStr > hojeStr) continue; // não faz sentido listar dias futuros
      dias.push(getDayMetrics(
        dateStr, userRecords,
        atestadoPorData[dateStr] || null,
        feriadoPorData[dateStr] || null,
        getVacationForDate(userId, dateStr),
        abonoPorData[dateStr] || null
      ));
    }

    const totalHorasTrabalhadas = dias.reduce((acc, d) => acc + (d.horasTrabalhadas || 0), 0);
    const totalHorasExtras = dias.reduce((acc, d) => acc + (d.horasExtras !== null ? d.horasExtras : 0), 0);

    return { user, dias, totalHorasTrabalhadas, totalHorasExtras };
  };

  const generateReport = () => generateReportFor(reportUser, reportMonth, reportYear);

  // Gera e baixa um PDF do relatório mensal já calculado (report = retorno de generateReport()).
  // A coluna Observações traz somente atestado médico, feriado e férias.
  const handleExportReportPDF = (report, mesStr, anoStr) => {
    const nomesMeses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    const nomeMes = nomesMeses[parseInt(mesStr)];

    const doc = new jsPDF();

    doc.setFontSize(16);
    doc.setFont(undefined, 'bold');
    doc.text('Relatório de Ponto', 14, 18);

    doc.setFontSize(11);
    doc.setFont(undefined, 'normal');
    doc.text(`Funcionário: ${report.user.name}`, 14, 26);
    doc.text(`Período: ${nomeMes} de ${anoStr}`, 14, 32);

    doc.setFont(undefined, 'bold');
    doc.text(`Horas trabalhadas: ${formatHoras(report.totalHorasTrabalhadas)}`, 14, 40);
    doc.text(`Horas extras: ${formatHoras(report.totalHorasExtras)}`, 90, 40);
    doc.setFont(undefined, 'normal');

    const linhas = report.dias.map((dia) => {
      const diaSemana = getDiaSemana(dia.date);

      const observacoes = [];
      if (dia.temAtestado) observacoes.push(`Atestado ${dia.atestadoHoras}h`);
      if (dia.temAbono) observacoes.push(`Abono ${dia.abonoHoras}h`);
      if (dia.isHoliday) observacoes.push('Feriado');
      if (dia.isVacation) observacoes.push('Férias');

      return [
        formatDate(dia.date),
        diaSemana.nome,
        formatHoraCurta(dia.entrada),
        formatHoraCurta(dia.inicioIntervalo),
        formatHoraCurta(dia.fimIntervalo),
        formatHoraCurta(dia.saida),
        dia.status === 'incompleto' ? '—' : formatHoras(dia.horasTrabalhadas),
        dia.status === 'incompleto' ? '—' : formatHoras(dia.horasExtras),
        observacoes.join(', '),
      ];
    });

    autoTable(doc, {
      startY: 46,
      head: [['Data', 'Dia', 'Entrada', 'Início Int.', 'Fim Int.', 'Saída', 'Trabalhadas', 'Extras', 'Observações']],
      body: linhas,
      styles: { fontSize: 7.5, cellPadding: 2 },
      headStyles: { fillColor: [79, 70, 229] },
      columnStyles: { 8: { cellWidth: 40 } },
      didParseCell: (data) => {
        // Destaca fins de semana em cinza claro
        if (data.section === 'body') {
          const dateStr = report.dias[data.row.index].date;
          const diaSemana = getDiaSemana(dateStr);
          if (diaSemana.isFimDeSemana) {
            data.cell.styles.fillColor = [245, 245, 245];
            data.cell.styles.textColor = [160, 160, 160];
          }
        }
      },
    });

    const dataGeracao = new Date().toLocaleString('pt-BR');
    const paginaAltura = doc.internal.pageSize.getHeight();
    doc.setFontSize(8);
    doc.setTextColor(150);
    doc.text(`Gerado em ${dataGeracao}`, 14, paginaAltura - 10);

    const nomeArquivo = `relatorio-${report.user.name.replace(/\s+/g, '_').toLowerCase()}-${mesStr}-${anoStr}.pdf`;
    doc.save(nomeArquivo);
  };

  // Gera a lista de inconsistências (dias com 1 ou 3 marcações) de um
  // funcionário no mês/ano selecionado, considerando apenas dias já
  // encerrados (anteriores a hoje) — o dia atual, mesmo incompleto até agora,
  // ainda pode receber novas marcações e não é considerado inconsistente.
  // userIdParam/mesParam/anoParam permitem reaproveitar esta função tanto na
  // tela de Inconsistências do admin (usa os estados inconsistencyUser/Month/Year
  // por padrão) quanto na tela "Minhas Pendências" do funcionário (passa o
  // próprio usuário e o mês/ano selecionado nessa tela).
  const generateInconsistencies = (userIdParam, mesParam, anoParam) => {
    const uid = userIdParam || inconsistencyUser;
    const mesSel = mesParam || inconsistencyMonth;
    const anoSel = anoParam || inconsistencyYear;
    if (!uid || !mesSel || !anoSel) return null;

    const user = users.find(u => u.id === uid);
    const hoje = new Date();
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;

    // A regra em si vive em src/lib/pontoCalc.js (compartilhada com o aviso
    // diário por e-mail do servidor).
    const inconsistencias = calcularInconsistencias({
      userId: uid, mes: parseInt(mesSel), ano: parseInt(anoSel), hojeStr,
      registros: timeRecords, atestados: medicalCertificates, abonos: excusedHours,
      feriados: holidays, ferias: vacations,
    });

    return { user, inconsistencias };
  };

  // Conta, para o funcionário logado, quantas inconsistências "acionáveis"
  // (resolvíveis por horário e ainda sem correção pendente de aprovação)
  // existem — usado para o indicador na aba "Minhas Pendências". Varre os
  // últimos 3 meses (atual + 2 anteriores) para não sumir com pendências
  // antigas ainda não resolvidas.
  // Conta quantas inconsistências "acionáveis" (resolvíveis por horário e
  // ainda sem correção aprovada/pendente) existem num mês específico.
  const contarPendenciasDoMes = (mes, ano) => {
    const resultado = generateInconsistencies(currentUser.id, mes, ano);
    if (!resultado) return 0;
    let total = 0;
    resultado.inconsistencias.forEach(inc => {
      const resolvivel = inc.status === 'incompleto' || inc.status === 'sem-registro';
      if (!resolvivel) return;
      const correcao = correcoesPendentes.find(c => c.userId === currentUser.id && c.date === inc.date);
      if (!correcao || correcao.status === 'rejeitado') total++;
    });
    return total;
  };

  const getMinhasPendenciasCount = () => {
    if (!currentUser || currentUser.profile !== 'employee') return 0;
    let total = 0;
    const base = new Date();
    for (let i = 0; i < 3; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const mes = String(d.getMonth() + 1).padStart(2, '0');
      const ano = String(d.getFullYear());
      total += contarPendenciasDoMes(mes, ano);
    }
    return total;
  };

  // Lista, para o filtro de "Minhas Pendências", quais dos últimos 3 meses
  // têm pendência — vira as pills abaixo do seletor de mês/ano, pra não
  // deixar o funcionário procurando mês a mês qual tem pendência.
  const getMesesComPendencia = () => {
    if (!currentUser || currentUser.profile !== 'employee') return [];
    const nomesAbrev = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const base = new Date();
    const meses = [];
    for (let i = 0; i < 3; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const mes = String(d.getMonth() + 1).padStart(2, '0');
      const ano = String(d.getFullYear());
      const count = contarPendenciasDoMes(mes, ano);
      if (count > 0) {
        meses.push({ mes, ano, count, label: `${nomesAbrev[parseInt(mes)]}/${ano}` });
      }
    }
    return meses;
  };

  // Lista, para o funcionário logado, quais meses já encerrados ainda não
  // foram aceitos e já estão prontos pra isso (sem nenhuma pendência em
  // aberto) — vira o badge e as pills de "Meu Espelho".
  const getMesesEspelhoParaAceitar = () => {
    if (!currentUser || currentUser.profile !== 'employee') return [];
    const nomesAbrev = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const base = new Date();
    const meses = [];
    for (let i = 1; i <= 3; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const mes = String(d.getMonth() + 1).padStart(2, '0');
      const ano = String(d.getFullYear());
      if (getAceite(currentUser.id, mes, ano)) continue; // já aceito
      const resultado = generateInconsistencies(currentUser.id, mes, ano);
      const count = resultado ? resultado.inconsistencias.length : 0;
      if (count === 0) {
        meses.push({ mes, ano, label: `${nomesAbrev[parseInt(mes)]}/${ano}` });
      }
    }
    return meses.reverse(); // do mais antigo pro mais recente, pra aceitar em ordem
  };

  // ===== Aceite do espelho do mês (trava o mês) =====

  const getAceite = (userId, mes, ano) =>
    aceitesEspelho.find(a => a.userId === userId && a.month === parseInt(mes) && a.year === parseInt(ano));

  const isMonthLocked = (userId, mes, ano) => !!getAceite(userId, mes, ano);

  // Um mês só pode ser aceito depois de encerrado (não o mês/ano corrente nem futuro)
  const isMesEncerrado = (mes, ano) => {
    const hoje = new Date();
    const anoAtual = hoje.getFullYear();
    const mesAtual = hoje.getMonth() + 1;
    const anoNum = parseInt(ano);
    const mesNum = parseInt(mes);
    return anoNum < anoAtual || (anoNum === anoAtual && mesNum < mesAtual);
  };

  // Funcionário aceita o espelho do mês selecionado em "Meu Espelho". Só é
  // permitido se o mês já estiver encerrado e sem nenhuma inconsistência
  // (incluindo correções ainda pendentes de aprovação) em aberto.
  const handleAcceptEspelho = async () => {
    if (!currentUser) return;
    setAcceptEspelhoSaving(true);
    try {
      const inserido = await supabaseRequest('aceites_espelho', 'POST', {
        body: { user_id: currentUser.id, month: parseInt(myReportMonth), year: parseInt(myReportYear) },
      });
      const novo = dbAceiteToApp(inserido[0]);
      setAceitesEspelho(prev => [...prev, novo]);
      setConfirmAcceptEspelho(false);
    } catch (error) {
      console.error('Erro ao aceitar espelho:', error);
      alert('Não foi possível registrar o aceite: ' + error.message);
    } finally {
      setAcceptEspelhoSaving(false);
    }
  };

  const openReopenEspelhoModal = (aceite, userName) => {
    setReopeningEspelho({ ...aceite, userName });
    setReopenMotivo('');
  };

  // Admin reabre um mês já aceito: remove a trava e grava o motivo no
  // histórico de reaberturas, para auditoria.
  const handleConfirmReopenEspelho = async () => {
    if (!reopeningEspelho || !reopenMotivo.trim()) return;
    setReopenSaving(true);
    try {
      await supabaseRequest('reaberturas_espelho', 'POST', {
        body: {
          user_id: reopeningEspelho.userId,
          month: reopeningEspelho.month,
          year: reopeningEspelho.year,
          motivo: reopenMotivo.trim(),
          reopened_by: currentUser.id,
          reopened_by_name: currentUser.name,
          previous_accepted_at: reopeningEspelho.acceptedAt,
        },
      });
      await supabaseRequest('aceites_espelho', 'DELETE', { query: `?id=eq.${reopeningEspelho.id}` });

      setReaberturasEspelho(prev => [{
        userId: reopeningEspelho.userId, month: reopeningEspelho.month, year: reopeningEspelho.year,
        motivo: reopenMotivo.trim(), reopenedBy: currentUser.id, reopenedByName: currentUser.name,
        previousAcceptedAt: reopeningEspelho.acceptedAt, createdAt: new Date().toISOString(),
      }, ...prev]);
      setAceitesEspelho(prev => prev.filter(a => a.id !== reopeningEspelho.id));
      setReopeningEspelho(null);
      setReopenMotivo('');
    } catch (error) {
      console.error('Erro ao reabrir espelho:', error);
      alert('Não foi possível reabrir o mês: ' + error.message);
    } finally {
      setReopenSaving(false);
    }
  };

  // Abre o modal de ajuste de ponto, pré-preenchendo com o que já existe
  // naquele dia. Pode ser chamado tanto a partir de uma inconsistência
  // quanto de qualquer dia normal na tela de Relatório.
  const openResolveModal = (dia, userId) => {
    const [anoDia, mesDia] = dia.date.split('-');
    if (isMonthLocked(userId, mesDia, anoDia)) {
      alert('Este mês já foi aceito pelo funcionário e está travado. Reabra o mês na tela de Relatório antes de editar.');
      return;
    }
    setResolveUserId(userId);
    setResolveDate(dia.date);
    setResolveEntrada(dia.entrada ? dia.entrada.substring(0, 5) : '');
    setResolveInicioIntervalo(dia.inicioIntervalo ? dia.inicioIntervalo.substring(0, 5) : '');
    setResolveFimIntervalo(dia.fimIntervalo ? dia.fimIntervalo.substring(0, 5) : '');
    setResolveSaida(dia.saida ? dia.saida.substring(0, 5) : '');
    setResolveTemAtestado(!!dia.temAtestado);
    setResolveAtestadoHoras(dia.atestadoHoras != null ? String(dia.atestadoHoras) : '');
    setResolveTemAbono(!!dia.temAbono);
    setResolveAbonoHoras(dia.abonoHoras != null ? String(dia.abonoHoras) : '');
    setResolveEhFeriado(!!dia.isHoliday);
    setResolveJustificativa('');
    setResolveError('');
    setResolveOriginalDia(dia);
    setResolveModalOpen(true);
  };

  const closeResolveModal = () => {
    setResolveModalOpen(false);
    setResolveError('');
    setResolveOriginalDia(null);
  };

  // Salva a correção de horários (e, se marcado, o atestado médico): valida,
  // apaga os lançamentos antigos do dia e insere os novos, marcados como
  // ajuste manual com a justificativa informada.
  const handleSaveHorarios = async () => {
    setResolveError('');

    if (!resolveJustificativa.trim()) {
      setResolveError('Informe a justificativa do ajuste.');
      return;
    }

    if (resolveTemAtestado && (!resolveAtestadoHoras || parseFloat(resolveAtestadoHoras) <= 0)) {
      setResolveError('Informe a quantidade de horas do atestado médico.');
      return;
    }

    if (resolveTemAbono && (!resolveAbonoHoras || parseFloat(resolveAbonoHoras) <= 0)) {
      setResolveError('Informe a quantidade de horas abonadas.');
      return;
    }

    const atestadoHorasNum = resolveTemAtestado ? parseFloat(resolveAtestadoHoras) : null;
    const abonoHorasNum = resolveTemAbono ? parseFloat(resolveAbonoHoras) : null;
    const coberturaIntegral =
      (resolveTemAtestado && atestadoHorasNum >= JORNADA_DIARIA_HORAS) ||
      (resolveTemAbono && abonoHorasNum >= JORNADA_DIARIA_HORAS);

    // Entrada e saída só podem ficar em branco quando atestado ou abono cobrem
    // a jornada inteira (dia sem nenhuma marcação, justificado integralmente).
    if (!coberturaIntegral && (!resolveEntrada || !resolveSaida)) {
      setResolveError(`Informe entrada e saída (só é possível deixar em branco se o atestado ou o abono cobrir a jornada inteira de ${JORNADA_DIARIA_HORAS}h).`);
      return;
    }

    // Monta a lista de horários preenchidos, na ordem esperada
    const horarios = [
      ...(resolveEntrada ? [{ label: 'entrada', valor: resolveEntrada }] : []),
      ...(resolveInicioIntervalo ? [{ label: 'início intervalo', valor: resolveInicioIntervalo }] : []),
      ...(resolveFimIntervalo ? [{ label: 'fim intervalo', valor: resolveFimIntervalo }] : []),
      ...(resolveSaida ? [{ label: 'saída', valor: resolveSaida }] : []),
    ];

    if (horarios.length > 0 && (!resolveEntrada || !resolveSaida)) {
      setResolveError('Se informar algum horário, entrada e saída são obrigatórios.');
      return;
    }

    // Valida ordem cronológica estrita entre os horários preenchidos
    for (let i = 0; i < horarios.length - 1; i++) {
      if (horarios[i].valor >= horarios[i + 1].valor) {
        setResolveError(`O horário de "${horarios[i + 1].label}" precisa ser depois do de "${horarios[i].label}".`);
        return;
      }
    }
    // Regra explícita: início/fim de intervalo, se informados, devem ambos estar presentes
    if ((resolveInicioIntervalo && !resolveFimIntervalo) || (!resolveInicioIntervalo && resolveFimIntervalo)) {
      setResolveError('Preencha início E fim do intervalo, ou deixe os dois em branco.');
      return;
    }

    setResolveSaving(true);
    try {
      const usuarioAlvo = users.find(u => u.id === resolveUserId);

      // Remove os lançamentos antigos daquele dia (se houver)
      await supabaseRequest('registros_ponto', 'DELETE', {
        query: `?user_id=eq.${resolveUserId}&date=eq.${resolveDate}`
      });

      let novosRegistros = [];
      if (horarios.length > 0) {
        const linhas = horarios.map((h, idx) => ({
          user_id: resolveUserId,
          user_name: usuarioAlvo.name,
          date: resolveDate,
          time: `${h.valor}:00`,
          datetime: `${resolveDate}T${h.valor}:00`,
          type: idx % 2 === 0 ? 'entrada' : 'saída',
          manually_adjusted: true,
          adjustment_reason: resolveJustificativa.trim(),
        }));
        const inseridos = await supabaseRequest('registros_ponto', 'POST', { body: linhas });
        novosRegistros = inseridos.map(dbRecordToApp);
      }

      // Atualiza o estado local: remove os antigos daquele dia/usuário e adiciona os novos
      setTimeRecords([
        ...timeRecords.filter(r => !(r.userId === resolveUserId && r.date === resolveDate)),
        ...novosRegistros,
      ]);

      // Salva (ou remove) o atestado médico para este dia
      if (resolveTemAtestado) {
        const existente = medicalCertificates.find(a => a.userId === resolveUserId && a.date === resolveDate);
        if (existente) {
          await supabaseRequest('atestados', 'PATCH', {
            query: `?id=eq.${existente.id}`,
            body: { hours: atestadoHorasNum, justification: resolveJustificativa.trim() }
          });
          setMedicalCertificates(medicalCertificates.map(a =>
            a.id === existente.id ? { ...a, hours: atestadoHorasNum, justification: resolveJustificativa.trim() } : a
          ));
        } else {
          const inserido = await supabaseRequest('atestados', 'POST', {
            body: { user_id: resolveUserId, date: resolveDate, hours: atestadoHorasNum, justification: resolveJustificativa.trim() }
          });
          const novo = inserido[0];
          setMedicalCertificates([...medicalCertificates, {
            id: novo.id, userId: novo.user_id, date: novo.date, hours: parseFloat(novo.hours), justification: novo.justification
          }]);
        }
      } else {
        // Se desmarcou o atestado, remove um eventual atestado salvo antes para este dia
        const existente = medicalCertificates.find(a => a.userId === resolveUserId && a.date === resolveDate);
        if (existente) {
          await supabaseRequest('atestados', 'DELETE', { query: `?id=eq.${existente.id}` });
          setMedicalCertificates(medicalCertificates.filter(a => a.id !== existente.id));
        }
      }

      // Salva (ou remove) o abono de horas para este dia
      if (resolveTemAbono) {
        const existente = excusedHours.find(a => a.userId === resolveUserId && a.date === resolveDate);
        if (existente) {
          await supabaseRequest('horas_abonadas', 'PATCH', {
            query: `?id=eq.${existente.id}`,
            body: { hours: abonoHorasNum, justification: resolveJustificativa.trim() }
          });
          setExcusedHours(excusedHours.map(a =>
            a.id === existente.id ? { ...a, hours: abonoHorasNum, justification: resolveJustificativa.trim() } : a
          ));
        } else {
          const inserido = await supabaseRequest('horas_abonadas', 'POST', {
            body: { user_id: resolveUserId, date: resolveDate, hours: abonoHorasNum, justification: resolveJustificativa.trim() }
          });
          const novo = inserido[0];
          setExcusedHours([...excusedHours, {
            id: novo.id, userId: novo.user_id, date: novo.date, hours: parseFloat(novo.hours), justification: novo.justification
          }]);
        }
      } else {
        // Se desmarcou o abono, remove um eventual abono salvo antes para este dia
        const existente = excusedHours.find(a => a.userId === resolveUserId && a.date === resolveDate);
        if (existente) {
          await supabaseRequest('horas_abonadas', 'DELETE', { query: `?id=eq.${existente.id}` });
          setExcusedHours(excusedHours.filter(a => a.id !== existente.id));
        }
      }

      // Se havia uma correção enviada pelo funcionário pendente de aprovação
      // para este mesmo dia, o ajuste do admin já resolveu o dia — marca essa
      // correção como aprovada para não deixá-la pendurada indefinidamente.
      await resolverCorrecaoPendenteDoDia(resolveUserId, resolveDate);

      closeResolveModal();
    } catch (error) {
      console.error('Erro ao salvar correção:', error);
      setResolveError('Erro ao salvar: ' + error.message);
    } finally {
      setResolveSaving(false);
    }
  };

  // Exclui todos os lançamentos de ponto de um funcionário em um dia
  // específico (chamado a partir do modal de confirmação nos cards do
  // Relatório). Não mexe em atestado/férias/feriado do dia, só nas marcações.
  const handleDeleteDayRecords = async () => {
    if (!confirmDeleteDia) return;
    const [anoDia, mesDia] = confirmDeleteDia.date.split('-');
    if (isMonthLocked(confirmDeleteDia.userId, mesDia, anoDia)) {
      alert('Este mês já foi aceito pelo funcionário e está travado. Reabra o mês antes de excluir lançamentos.');
      setConfirmDeleteDia(null);
      return;
    }
    setDeletingDia(true);
    try {
      await supabaseRequest('registros_ponto', 'DELETE', {
        query: `?user_id=eq.${confirmDeleteDia.userId}&date=eq.${confirmDeleteDia.date}`
      });
      setTimeRecords(timeRecords.filter(r => !(r.userId === confirmDeleteDia.userId && r.date === confirmDeleteDia.date)));
      setConfirmDeleteDia(null);
    } catch (error) {
      console.error('Erro ao excluir lançamentos do dia:', error);
      alert('Não foi possível excluir: ' + error.message);
    } finally {
      setDeletingDia(false);
    }
  };

  // Marca o dia como feriado: some da lista de inconsistências dali pra frente,
  // e remove eventuais lançamentos equivocados deste funcionário nesse dia.
  const handleMarkHoliday = async () => {
    setResolveError('');

    if (!resolveJustificativa.trim()) {
      setResolveError('Informe a justificativa do ajuste.');
      return;
    }

    setResolveSaving(true);
    try {
      try {
        await supabaseRequest('feriados', 'POST', {
          body: { date: resolveDate, description: resolveJustificativa.trim() },
        });
      } catch (err) {
        // Se já existir (conflito de data única), atualiza a descrição em vez de falhar
        await supabaseRequest('feriados', 'PATCH', {
          query: `?date=eq.${resolveDate}`,
          body: { description: resolveJustificativa.trim() }
        });
      }

      // Remove lançamentos equivocados deste funcionário nesse dia, já que
      // um feriado não deveria ter marcações de ponto.
      await supabaseRequest('registros_ponto', 'DELETE', {
        query: `?user_id=eq.${resolveUserId}&date=eq.${resolveDate}`
      });
      setTimeRecords(timeRecords.filter(r => !(r.userId === resolveUserId && r.date === resolveDate)));

      if (!holidays.some(h => h.date === resolveDate)) {
        setHolidays([...holidays, { date: resolveDate, description: resolveJustificativa.trim() }]);
      } else {
        setHolidays(holidays.map(h => h.date === resolveDate ? { ...h, description: resolveJustificativa.trim() } : h));
      }

      await resolverCorrecaoPendenteDoDia(resolveUserId, resolveDate);

      closeResolveModal();
    } catch (error) {
      console.error('Erro ao marcar feriado:', error);
      setResolveError('Erro ao salvar: ' + error.message);
    } finally {
      setResolveSaving(false);
    }
  };

  // Ponto único de salvamento: decide entre marcar feriado ou corrigir
  // horários/atestado, dependendo do checkbox "É feriado".
  const handleSaveAjuste = () => {
    if (resolveEhFeriado) {
      handleMarkHoliday();
    } else {
      handleSaveHorarios();
    }
  };

  // ===== Correção de inconsistências pelo funcionário (pendente de aprovação) =====

  // Se existir uma correção pendente enviada pelo funcionário para este
  // usuário/dia, marca como aprovada (silenciosamente) — usado quando o
  // próprio admin resolve o dia diretamente, para não deixar a correção
  // pendurada como "aguardando aprovação" para sempre.
  const resolverCorrecaoPendenteDoDia = async (userId, date) => {
    const pendente = correcoesPendentes.find(c => c.userId === userId && c.date === date && c.status === 'pendente');
    if (!pendente) return;
    const agora = new Date().toISOString();
    await supabaseRequest('correcoes_pendentes', 'PATCH', {
      query: `?id=eq.${pendente.id}`,
      body: { status: 'aprovado', resolved_at: agora },
    });
    setCorrecoesPendentes(prev => prev.map(c => c.id === pendente.id ? { ...c, status: 'aprovado', resolvedAt: agora } : c));
  };

  // Aprova uma correção enviada pelo funcionário: aplica os horários
  // propostos ao dia (mesma lógica de handleSaveHorarios) e marca a
  // correção como aprovada.
  const handleApproveCorrecao = async (correcao) => {
    setApprovingCorrecaoId(correcao.id);
    try {
      const usuarioAlvo = users.find(u => u.id === correcao.userId);

      await supabaseRequest('registros_ponto', 'DELETE', {
        query: `?user_id=eq.${correcao.userId}&date=eq.${correcao.date}`
      });

      const horarios = [
        ...(correcao.entrada ? [{ label: 'entrada', valor: correcao.entrada }] : []),
        ...(correcao.inicioIntervalo ? [{ label: 'início intervalo', valor: correcao.inicioIntervalo }] : []),
        ...(correcao.fimIntervalo ? [{ label: 'fim intervalo', valor: correcao.fimIntervalo }] : []),
        ...(correcao.saida ? [{ label: 'saída', valor: correcao.saida }] : []),
      ];

      let novosRegistros = [];
      if (horarios.length > 0) {
        const linhas = horarios.map((h, idx) => ({
          user_id: correcao.userId,
          user_name: usuarioAlvo?.name || '',
          date: correcao.date,
          time: `${h.valor}:00`,
          datetime: `${correcao.date}T${h.valor}:00`,
          type: idx % 2 === 0 ? 'entrada' : 'saída',
          manually_adjusted: true,
          adjustment_reason: `Corrigido pelo funcionário: ${correcao.justification}`,
        }));
        const inseridos = await supabaseRequest('registros_ponto', 'POST', { body: linhas });
        novosRegistros = inseridos.map(dbRecordToApp);
      }

      setTimeRecords(prev => [
        ...prev.filter(r => !(r.userId === correcao.userId && r.date === correcao.date)),
        ...novosRegistros,
      ]);

      const agora = new Date().toISOString();
      await supabaseRequest('correcoes_pendentes', 'PATCH', {
        query: `?id=eq.${correcao.id}`,
        body: { status: 'aprovado', resolved_at: agora },
      });
      setCorrecoesPendentes(prev => prev.map(c => c.id === correcao.id ? { ...c, status: 'aprovado', resolvedAt: agora } : c));
    } catch (error) {
      console.error('Erro ao aprovar correção:', error);
      alert('Não foi possível aprovar a correção: ' + error.message);
    } finally {
      setApprovingCorrecaoId(null);
    }
  };

  const handleConfirmRejectCorrecao = async () => {
    if (!rejectingCorrecao) return;
    if (!rejectMotivo.trim()) return;
    setRejectSaving(true);
    try {
      const agora = new Date().toISOString();
      await supabaseRequest('correcoes_pendentes', 'PATCH', {
        query: `?id=eq.${rejectingCorrecao.id}`,
        body: { status: 'rejeitado', rejection_reason: rejectMotivo.trim(), resolved_at: agora },
      });
      setCorrecoesPendentes(prev => prev.map(c => c.id === rejectingCorrecao.id ? { ...c, status: 'rejeitado', rejectionReason: rejectMotivo.trim(), resolvedAt: agora } : c));
      setRejectingCorrecao(null);
      setRejectMotivo('');
    } catch (error) {
      console.error('Erro ao rejeitar correção:', error);
      alert('Não foi possível rejeitar a correção: ' + error.message);
    } finally {
      setRejectSaving(false);
    }
  };

  // Abre o modal do funcionário para propor a correção de um dia
  // inconsistente. Pré-preenche com os horários já registrados naquele dia
  // (igual ao modal do admin) ou, se já houver uma correção rejeitada
  // anterior para o mesmo dia, com o que foi proposto da última vez.
  const openMyCorrectionModal = (inc) => {
    const anterior = correcoesPendentes.find(c => c.userId === currentUser.id && c.date === inc.date);
    setMyCorrectionExistente(anterior || null);
    setMyCorrectionDate(inc.date);
    setMyCorrectionOriginalDia(inc);
    if (anterior && anterior.status === 'rejeitado') {
      setMyCorrectionEntrada(anterior.entrada ? anterior.entrada.substring(0, 5) : '');
      setMyCorrectionInicioIntervalo(anterior.inicioIntervalo ? anterior.inicioIntervalo.substring(0, 5) : '');
      setMyCorrectionFimIntervalo(anterior.fimIntervalo ? anterior.fimIntervalo.substring(0, 5) : '');
      setMyCorrectionSaida(anterior.saida ? anterior.saida.substring(0, 5) : '');
      setMyCorrectionJustificativa(anterior.justification || '');
    } else {
      setMyCorrectionEntrada(inc.entrada ? inc.entrada.substring(0, 5) : '');
      setMyCorrectionInicioIntervalo(inc.inicioIntervalo ? inc.inicioIntervalo.substring(0, 5) : '');
      setMyCorrectionFimIntervalo(inc.fimIntervalo ? inc.fimIntervalo.substring(0, 5) : '');
      setMyCorrectionSaida(inc.saida ? inc.saida.substring(0, 5) : '');
      setMyCorrectionJustificativa('');
    }
    setMyCorrectionError('');
    setMyCorrectionModalOpen(true);
  };

  // Abre a correção do dia indicado no link (?corrigir=AAAA-MM-DD) assim que
  // o funcionário estiver logado e os dados carregados. Se o dia já não tem
  // pendência (ou a correção já foi enviada), só avisa e leva às pendências.
  useEffect(() => {
    if (!linkCorrecao || isLoading || showLogin || !currentUser) return;
    const data = linkCorrecao;
    setLinkCorrecao(null);
    try { sessionStorage.removeItem(DEEPLINK_CORRIGIR_KEY); } catch (e) { /* ignora */ }
    if (currentUser.profile !== 'employee') return;

    const [ano, mes, dia] = data.split('-');
    setPendingMonth(mes);
    setPendingYear(ano);
    setActiveView('mypendencias');

    const resultado = generateInconsistencies(currentUser.id, mes, ano);
    const inc = resultado ? resultado.inconsistencias.find(i => i.date === data) : null;
    const resolvivel = !!inc && (inc.status === 'incompleto' || inc.status === 'sem-registro');
    const correcao = correcoesPendentes.find(c => c.userId === currentUser.id && c.date === data);

    if (!resolvivel) {
      alert(`O dia ${dia}/${mes}/${ano} não tem mais pendência para corrigir.`);
      return;
    }
    if (correcao && correcao.status !== 'rejeitado') {
      alert(`A correção do dia ${dia}/${mes}/${ano} já foi enviada e está aguardando aprovação.`);
      return;
    }
    openMyCorrectionModal(inc);
  }, [linkCorrecao, isLoading, showLogin, currentUser]);

  const closeMyCorrectionModal = () => {
    setMyCorrectionModalOpen(false);
    setMyCorrectionError('');
    setMyCorrectionOriginalDia(null);
    setMyCorrectionExistente(null);
  };

  // Envia (ou reenvia, se a anterior foi rejeitada) a proposta de correção
  // de horários do funcionário. Fica com status "pendente" até o admin
  // aprovar ou rejeitar — não altera registros_ponto diretamente.
  const handleSubmitMyCorrection = async () => {
    setMyCorrectionError('');

    const [anoDia, mesDia] = myCorrectionDate.split('-');
    if (isMonthLocked(currentUser.id, mesDia, anoDia)) {
      setMyCorrectionError('Este mês já foi aceito e está travado. Fale com o administrador para reabri-lo.');
      return;
    }

    if (!myCorrectionJustificativa.trim()) {
      setMyCorrectionError('Informe a justificativa da correção.');
      return;
    }
    if (!myCorrectionEntrada || !myCorrectionSaida) {
      setMyCorrectionError('Informe entrada e saída.');
      return;
    }

    const horarios = [
      ...(myCorrectionEntrada ? [{ label: 'entrada', valor: myCorrectionEntrada }] : []),
      ...(myCorrectionInicioIntervalo ? [{ label: 'início intervalo', valor: myCorrectionInicioIntervalo }] : []),
      ...(myCorrectionFimIntervalo ? [{ label: 'fim intervalo', valor: myCorrectionFimIntervalo }] : []),
      ...(myCorrectionSaida ? [{ label: 'saída', valor: myCorrectionSaida }] : []),
    ];

    for (let i = 0; i < horarios.length - 1; i++) {
      if (horarios[i].valor >= horarios[i + 1].valor) {
        setMyCorrectionError(`O horário de "${horarios[i + 1].label}" precisa ser depois do de "${horarios[i].label}".`);
        return;
      }
    }
    if ((myCorrectionInicioIntervalo && !myCorrectionFimIntervalo) || (!myCorrectionInicioIntervalo && myCorrectionFimIntervalo)) {
      setMyCorrectionError('Preencha início E fim do intervalo, ou deixe os dois em branco.');
      return;
    }

    setMyCorrectionSaving(true);
    try {
      const body = {
        entrada: myCorrectionEntrada || null,
        inicio_intervalo: myCorrectionInicioIntervalo || null,
        fim_intervalo: myCorrectionFimIntervalo || null,
        saida: myCorrectionSaida || null,
        justification: myCorrectionJustificativa.trim(),
        status: 'pendente',
        rejection_reason: null,
        resolved_at: null,
      };

      if (myCorrectionExistente) {
        await supabaseRequest('correcoes_pendentes', 'PATCH', {
          query: `?id=eq.${myCorrectionExistente.id}`,
          body,
        });
        setCorrecoesPendentes(prev => prev.map(c => c.id === myCorrectionExistente.id ? {
          ...c,
          entrada: body.entrada, inicioIntervalo: body.inicio_intervalo, fimIntervalo: body.fim_intervalo, saida: body.saida,
          justification: body.justification, status: 'pendente', rejectionReason: null, resolvedAt: null,
        } : c));
      } else {
        const inserido = await supabaseRequest('correcoes_pendentes', 'POST', {
          body: { user_id: currentUser.id, date: myCorrectionDate, ...body },
        });
        const novo = dbCorrecaoToApp(inserido[0]);
        setCorrecoesPendentes(prev => [...prev, novo]);
      }

      closeMyCorrectionModal();
    } catch (error) {
      console.error('Erro ao enviar correção:', error);
      setMyCorrectionError('Erro ao enviar: ' + error.message);
    } finally {
      setMyCorrectionSaving(false);
    }
  };

  // ===== Férias =====
  const [vacationUserId, setVacationUserId] = useState('');
  const [vacationStart, setVacationStart] = useState('');
  const [vacationEnd, setVacationEnd] = useState('');
  const [vacationError, setVacationError] = useState('');
  const [vacationSaving, setVacationSaving] = useState(false);
  const [editingVacationId, setEditingVacationId] = useState(null);
  const [showVacationForm, setShowVacationForm] = useState(false);
  const [vacationSearchQuery, setVacationSearchQuery] = useState('');
  const [vacationStatusFilter, setVacationStatusFilter] = useState('todas'); // 'todas' | 'andamento' | 'agendada' | 'concluida'
  const [vacationMenuOpenId, setVacationMenuOpenId] = useState(null);

  const resetVacationForm = () => {
    setVacationUserId('');
    setVacationStart('');
    setVacationEnd('');
    setVacationError('');
    setEditingVacationId(null);
    setShowVacationForm(false);
  };

  const handleEditVacationClick = (vacation) => {
    setEditingVacationId(vacation.id);
    setVacationUserId(vacation.userId);
    setVacationStart(vacation.startDate);
    setVacationEnd(vacation.endDate);
    setVacationError('');
    setShowVacationForm(true);
  };

  // Calcula o status de um período de férias em relação à data de hoje
  const getVacationStatus = (vacation) => {
    const hoje = new Date();
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    if (hojeStr < vacation.startDate) return 'agendada';
    if (hojeStr > vacation.endDate) return 'concluida';
    return 'andamento';
  };

  // Verifica se uma data (string 'YYYY-MM-DD') está dentro de algum período de
  // férias já registrado para o usuário informado.
  const isDateInVacation = (userId, dateStr) => {
    return vacations.some(v => v.userId === userId && dateStr >= v.startDate && dateStr <= v.endDate);
  };

  // Retorna o período de férias (se houver) que cobre a data informada.
  const getVacationForDate = (userId, dateStr) => {
    return vacations.find(v => v.userId === userId && dateStr >= v.startDate && dateStr <= v.endDate) || null;
  };

  const handleSaveVacation = async () => {
    setVacationError('');

    if (!vacationUserId || !vacationStart || !vacationEnd) {
      setVacationError('Selecione o funcionário e as duas datas.');
      return;
    }
    if (vacationEnd < vacationStart) {
      setVacationError('A data de fim não pode ser antes da data de início.');
      return;
    }

    const qtdDias = Math.round((new Date(vacationEnd) - new Date(vacationStart)) / 86400000) + 1;

    if (qtdDias > 30) {
      const confirmar = window.confirm(
        `Este período tem ${qtdDias} dias — mais que os 30 dias padrão de férias. Deseja confirmar mesmo assim?`
      );
      if (!confirmar) return;
    }

    // Verifica se há ponto registrado em algum dia do período (exceto o próprio
    // registro sendo editado, que pode manter seus próprios dias)
    const temPontoNoPeriodo = timeRecords.some(r =>
      r.userId === vacationUserId && r.date >= vacationStart && r.date <= vacationEnd
    );
    if (temPontoNoPeriodo) {
      setVacationError('Já existe ponto registrado em algum dia deste período. Ajuste ou remova esses registros antes de lançar as férias.');
      return;
    }

    setVacationSaving(true);
    try {
      const usuarioAlvo = users.find(u => u.id === vacationUserId);

      if (editingVacationId) {
        await supabaseRequest('ferias', 'PATCH', {
          query: `?id=eq.${editingVacationId}`,
          body: { user_id: vacationUserId, start_date: vacationStart, end_date: vacationEnd }
        });
        setVacations(vacations.map(v => v.id === editingVacationId
          ? { ...v, userId: vacationUserId, userName: usuarioAlvo.name, startDate: vacationStart, endDate: vacationEnd }
          : v
        ));
      } else {
        const inserido = await supabaseRequest('ferias', 'POST', {
          body: { user_id: vacationUserId, start_date: vacationStart, end_date: vacationEnd }
        });
        const novo = inserido[0];
        setVacations([...vacations, {
          id: novo.id, userId: novo.user_id, userName: usuarioAlvo.name, startDate: novo.start_date, endDate: novo.end_date
        }]);
      }
      resetVacationForm();
    } catch (error) {
      console.error('Erro ao salvar férias:', error);
      setVacationError('Erro ao salvar: ' + error.message);
    } finally {
      setVacationSaving(false);
    }
  };

  const handleDeleteVacation = async (vacation) => {
    if (!window.confirm(`Excluir o período de férias de ${vacation.userName} (${formatDate(vacation.startDate)} a ${formatDate(vacation.endDate)})?`)) {
      return;
    }
    try {
      await supabaseRequest('ferias', 'DELETE', { query: `?id=eq.${vacation.id}` });
      setVacations(vacations.filter(v => v.id !== vacation.id));
    } catch (error) {
      console.error('Erro ao excluir férias:', error);
      alert('Não foi possível excluir: ' + error.message);
    }
  };

  // ===== Alertas de horas extras =====
  const [showAlertForm, setShowAlertForm] = useState(false);
  const [alertUserId, setAlertUserId] = useState('');
  const [alertType, setAlertType] = useState('diario'); // 'diario' | 'semanal' | 'mensal'
  const [alertThreshold, setAlertThreshold] = useState('');
  const [alertError, setAlertError] = useState('');
  const [alertSaving, setAlertSaving] = useState(false);
  const [confirmDeleteAlert, setConfirmDeleteAlert] = useState(null);

  const resetAlertForm = () => {
    setShowAlertForm(false);
    setAlertUserId('');
    setAlertType('diario');
    setAlertThreshold('');
    setAlertError('');
  };

  const handleSaveAlert = async () => {
    setAlertError('');
    if (!alertUserId || !alertThreshold || parseFloat(alertThreshold) <= 0) {
      setAlertError('Selecione o funcionário e informe um limite de horas maior que zero.');
      return;
    }
    setAlertSaving(true);
    try {
      const usuarioAlvo = users.find(u => u.id === alertUserId);
      const inserido = await supabaseRequest('alertas_horas_extras', 'POST', {
        body: { user_id: alertUserId, type: alertType, threshold_hours: parseFloat(alertThreshold) }
      });
      const novo = inserido[0];
      setOvertimeAlerts([...overtimeAlerts, {
        id: novo.id, userId: novo.user_id, userName: usuarioAlvo.name, type: novo.type, thresholdHours: parseFloat(novo.threshold_hours)
      }]);
      resetAlertForm();
    } catch (error) {
      console.error('Erro ao salvar alerta:', error);
      setAlertError('Erro ao salvar: ' + error.message);
    } finally {
      setAlertSaving(false);
    }
  };

  const handleDeleteAlert = async () => {
    if (!confirmDeleteAlert) return;
    try {
      await supabaseRequest('alertas_horas_extras', 'DELETE', { query: `?id=eq.${confirmDeleteAlert.id}` });
      setOvertimeAlerts(overtimeAlerts.filter(a => a.id !== confirmDeleteAlert.id));
      setConfirmDeleteAlert(null);
    } catch (error) {
      console.error('Erro ao excluir alerta:', error);
      alert('Não foi possível excluir: ' + error.message);
    }
  };

  // ===== Avisos de inconsistência por e-mail =====
  // O envio em si é feito no servidor (api/cron-inconsistencias.js, todo dia
  // por volta das 18h). Aqui o admin só configura QUEM é monitorado e a
  // PARTIR DE QUANTAS inconsistências em aberto o e-mail deve ser disparado.
  const [showInconsAlertForm, setShowInconsAlertForm] = useState(false);
  const [inconsAlertEditing, setInconsAlertEditing] = useState(null); // aviso em edição (null = criando novo)
  const [inconsAlertUserId, setInconsAlertUserId] = useState('');
  const [inconsAlertThreshold, setInconsAlertThreshold] = useState('');
  const [inconsAlertError, setInconsAlertError] = useState('');
  const [inconsAlertSaving, setInconsAlertSaving] = useState(false);
  const [confirmDeleteInconsAlert, setConfirmDeleteInconsAlert] = useState(null);

  // Total de inconsistências em aberto de um funcionário nos últimos 3 meses
  // (mês atual + 2 anteriores) — mesma janela usada pelo servidor no e-mail.
  const contarInconsistenciasRecentes = (userId) =>
    getMesesComInconsistencia(userId).reduce((soma, m) => soma + m.count, 0);

  const resetInconsAlertForm = () => {
    setShowInconsAlertForm(false);
    setInconsAlertEditing(null);
    setInconsAlertUserId('');
    setInconsAlertThreshold('');
    setInconsAlertError('');
  };

  const openNewInconsAlert = () => {
    setInconsAlertEditing(null);
    setInconsAlertUserId('');
    setInconsAlertThreshold('');
    setInconsAlertError('');
    setShowInconsAlertForm(true);
  };

  const openEditInconsAlert = (alerta) => {
    setInconsAlertEditing(alerta);
    setInconsAlertUserId(alerta.userId);
    setInconsAlertThreshold(String(alerta.threshold));
    setInconsAlertError('');
    setShowInconsAlertForm(true);
  };

  const handleSaveInconsAlert = async () => {
    setInconsAlertError('');
    const limite = Number(inconsAlertThreshold);
    if (!inconsAlertUserId || !Number.isInteger(limite) || limite < 1) {
      setInconsAlertError('Selecione o funcionário e informe um número inteiro de inconsistências (1 ou mais).');
      return;
    }
    setInconsAlertSaving(true);
    try {
      const usuarioAlvo = users.find(u => u.id === inconsAlertUserId);
      if (inconsAlertEditing) {
        await supabaseRequest('alertas_inconsistencia', 'PATCH', {
          query: `?id=eq.${inconsAlertEditing.id}`,
          body: { threshold: limite },
        });
        setInconsistencyAlerts(prev => prev.map(a => a.id === inconsAlertEditing.id ? { ...a, threshold: limite } : a));
      } else {
        const inserido = await supabaseRequest('alertas_inconsistencia', 'POST', {
          body: { user_id: inconsAlertUserId, threshold: limite },
        });
        const novo = inserido[0];
        setInconsistencyAlerts(prev => [...prev, {
          id: novo.id, userId: novo.user_id, userName: usuarioAlvo.name, threshold: parseInt(novo.threshold, 10),
        }]);
      }
      resetInconsAlertForm();
    } catch (error) {
      console.error('Erro ao salvar aviso de inconsistência:', error);
      setInconsAlertError('Erro ao salvar: ' + error.message);
    } finally {
      setInconsAlertSaving(false);
    }
  };

  const handleDeleteInconsAlert = async () => {
    if (!confirmDeleteInconsAlert) return;
    try {
      await supabaseRequest('alertas_inconsistencia', 'DELETE', { query: `?id=eq.${confirmDeleteInconsAlert.id}` });
      setInconsistencyAlerts(prev => prev.filter(a => a.id !== confirmDeleteInconsAlert.id));
      setConfirmDeleteInconsAlert(null);
    } catch (error) {
      console.error('Erro ao excluir aviso de inconsistência:', error);
      alert('Não foi possível excluir: ' + error.message);
    }
  };

  // Soma as horas extras de uma lista de datas para um funcionário, usando as
  // mesmas regras do relatório (atestado, feriado, férias já consideradas).
  const somarHorasExtrasDatas = (userId, datas) => {
    const userRecords = timeRecords.filter(r => r.userId === userId);
    const userAtestados = medicalCertificates.filter(a => a.userId === userId);
    const atestadoPorData = Object.fromEntries(userAtestados.map(a => [a.date, a]));
    const userAbonos = excusedHours.filter(a => a.userId === userId);
    const abonoPorData = Object.fromEntries(userAbonos.map(a => [a.date, a]));
    const feriadoPorData = Object.fromEntries(holidays.map(h => [h.date, h]));

    return datas.reduce((soma, dateStr) => {
      const metrics = getDayMetrics(
        dateStr, userRecords,
        atestadoPorData[dateStr] || null,
        feriadoPorData[dateStr] || null,
        getVacationForDate(userId, dateStr),
        abonoPorData[dateStr] || null
      );
      return soma + (metrics.horasExtras || 0);
    }, 0);
  };

  // Calcula as horas extras acumuladas "até agora" no período do alerta
  // (dia de hoje, semana atual começando na segunda, ou mês atual).
  const getAlertCurrentHours = (alert) => {
    const hoje = new Date();
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;

    if (alert.type === 'diario') {
      return somarHorasExtrasDatas(alert.userId, [hojeStr]);
    }

    if (alert.type === 'semanal') {
      const diaSemanaHoje = hoje.getDay(); // 0 = domingo
      const deslocamentoSegunda = diaSemanaHoje === 0 ? 6 : diaSemanaHoje - 1;
      const datas = [];
      for (let i = 0; i <= deslocamentoSegunda; i++) {
        const d = new Date(hoje);
        d.setDate(hoje.getDate() - deslocamentoSegunda + i);
        datas.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
      }
      return somarHorasExtrasDatas(alert.userId, datas);
    }

    // mensal
    const ano = hoje.getFullYear();
    const mes = hoje.getMonth() + 1;
    const datas = [];
    for (let dia = 1; dia <= hoje.getDate(); dia++) {
      datas.push(`${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`);
    }
    return somarHorasExtrasDatas(alert.userId, datas);
  };

  const getAlertsWithStatus = () => {
    return overtimeAlerts.map(alert => {
      const horasAtuais = getAlertCurrentHours(alert);
      return { ...alert, horasAtuais, disparado: horasAtuais >= alert.thresholdHours };
    });
  };

  const formatDate = (dateStr) => {
    const [year, month, day] = dateStr.split('-');
    return `${day}/${month}/${year}`;
  };

  // Verifica se um dia (já processado por getDayMetrics) deve ser sinalizado
  // como inconsistência na tabela do relatório — mesma lógica usada na tela
  // de Inconsistências, mas aplicada linha a linha aqui.
  const isDiaInconsistente = (dia, diaSemana) => {
    const hoje = new Date();
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    if (dia.date >= hojeStr) return false; // hoje e datas futuras não contam
    if (dia.isHoliday) return false;
    if (dia.isVacation) return false;
    if (dia.status === 'incompleto') return true;
    if (dia.atestadoInsuficiente) return true;
    if (dia.abonoInsuficiente) return true;
    if (dia.status === 'sem-registro' && !diaSemana.isFimDeSemana) return true;
    return false;
  };

  // Resumo para a tela de Início: total de inconsistências do mês atual
  // (somando todos os funcionários) e quem está de férias hoje.
  // Conta inconsistências por funcionário num mês/ano específicos — reaproveitado
  // pela tela Início (mês atual) e pela tela de Inconsistências (mês selecionado).
  const getInconsistencyCountsByMonth = (mes, ano) => {
    const hoje = new Date();
    const hojeStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    const diasNoMes = new Date(ano, mes, 0).getDate();
    const funcionarios = users.filter(u => u.profile === 'employee');

    return funcionarios
      .map(func => {
        const userRecords = timeRecords.filter(r => r.userId === func.id);
        const userAtestados = medicalCertificates.filter(a => a.userId === func.id);
        const atestadoPorData = Object.fromEntries(userAtestados.map(a => [a.date, a]));
        const userAbonos = excusedHours.filter(a => a.userId === func.id);
        const abonoPorData = Object.fromEntries(userAbonos.map(a => [a.date, a]));

        let count = 0;
        for (let dia = 1; dia <= diasNoMes; dia++) {
          const dateStr = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
          if (dateStr >= hojeStr) continue;
          if (holidays.some(h => h.date === dateStr)) continue;
          if (isDateInVacation(func.id, dateStr)) continue;

          const metrics = getDayMetrics(dateStr, userRecords, atestadoPorData[dateStr] || null, null, null, abonoPorData[dateStr] || null);
          const diaSemana = getDiaSemana(dateStr);
          if (
            metrics.status === 'incompleto' ||
            metrics.atestadoInsuficiente ||
            metrics.abonoInsuficiente ||
            (metrics.status === 'sem-registro' && !diaSemana.isFimDeSemana)
          ) {
            count++;
          }
        }
        return { userId: func.id, userName: func.name, count };
      })
      .filter(f => f.count > 0);
  };

  // Agrega, para os últimos 3 meses, quais funcionários têm inconsistência
  // e em quais meses — evita o admin ter que abrir funcionário por
  // funcionário, mês por mês, só pra descobrir onde tem pendência.
  const getFuncionariosComInconsistenciaRecente = () => {
    const nomesAbrev = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const base = new Date();
    const porFuncionario = {};
    for (let i = 0; i < 3; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const mes = d.getMonth() + 1;
      const ano = d.getFullYear();
      getInconsistencyCountsByMonth(mes, ano).forEach(r => {
        if (!porFuncionario[r.userId]) {
          porFuncionario[r.userId] = { userId: r.userId, userName: r.userName, total: 0, meses: [] };
        }
        porFuncionario[r.userId].total += r.count;
        porFuncionario[r.userId].meses.push({
          mes: String(mes).padStart(2, '0'), ano: String(ano), count: r.count, label: `${nomesAbrev[mes]}/${ano}`,
        });
      });
    }
    return Object.values(porFuncionario).sort((a, b) => b.total - a.total);
  };

  // Para o funcionário já selecionado na tela Inconsistências, lista os
  // últimos 3 meses que têm alguma inconsistência (vira as pills abaixo do
  // seletor, igual à tela "Minhas Pendências" do funcionário).
  const getMesesComInconsistencia = (userId) => {
    const nomesAbrev = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const base = new Date();
    const meses = [];
    for (let i = 0; i < 3; i++) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const mes = String(d.getMonth() + 1).padStart(2, '0');
      const ano = String(d.getFullYear());
      const resultado = generateInconsistencies(userId, mes, ano);
      const count = resultado ? resultado.inconsistencias.length : 0;
      if (count > 0) {
        meses.push({ mes, ano, count, label: `${nomesAbrev[parseInt(mes)]}/${ano}` });
      }
    }
    return meses;
  };

  // Mensagem de WhatsApp com todas as pendências (últimos 3 meses) de um
  // funcionário, cada uma com link direto para corrigir. Ignora dias cuja
  // correção já foi enviada e aguarda aprovação do admin.
  const gerarMensagemWhatsapp = (userId) => {
    const user = users.find(u => u.id === userId);
    if (!user) return null;
    const pendencias = [];
    getMesesComInconsistencia(userId).forEach(({ mes, ano }) => {
      const resultado = generateInconsistencies(userId, mes, ano);
      (resultado ? resultado.inconsistencias : []).forEach((inc) => {
        const aguardando = correcoesPendentes.some(c => c.userId === userId && c.date === inc.date && c.status === 'pendente');
        if (aguardando) return;
        pendencias.push({
          date: inc.date,
          diaSemana: inc.diaSemana.nome.toLowerCase(),
          motivo: inc.motivo,
          resolvivel: inc.status === 'incompleto' || inc.status === 'sem-registro',
        });
      });
    });
    if (pendencias.length === 0) return null;
    pendencias.sort((a, b) => a.date.localeCompare(b.date));
    return {
      total: pendencias.length,
      texto: montarMensagemWhatsapp({ nome: user.name, pendencias, appUrl: `${window.location.origin}/` }),
    };
  };

  const copiarMensagemWhatsapp = async (userId) => {
    const msg = gerarMensagemWhatsapp(userId);
    if (!msg) return;
    let copiou = false;
    try {
      await navigator.clipboard.writeText(msg.texto);
      copiou = true;
    } catch (e) {
      try {
        const area = document.createElement('textarea');
        area.value = msg.texto;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        copiou = document.execCommand('copy');
        document.body.removeChild(area);
      } catch (e2) { /* cai no prompt abaixo */ }
    }
    if (!copiou) {
      window.prompt('Não consegui copiar sozinho. Copie a mensagem abaixo:', msg.texto);
      return;
    }
    setMensagemCopiada(true);
    setTimeout(() => setMensagemCopiada(false), 2500);
  };

  const abrirMensagemNoWhatsapp = (userId) => {
    const msg = gerarMensagemWhatsapp(userId);
    if (!msg) return;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg.texto)}`, '_blank', 'noopener');
  };

  const getHomeSummary = () => {
    const hoje = new Date();
    const ano = hoje.getFullYear();
    const mes = hoje.getMonth() + 1;
    const hojeStr = `${ano}-${String(mes).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    const funcionarios = users.filter(u => u.profile === 'employee');

    const inconsistenciasPorFuncionario = getInconsistencyCountsByMonth(mes, ano);
    const totalInconsistencias = inconsistenciasPorFuncionario.reduce((acc, f) => acc + f.count, 0);

    const funcionariosDeFerias = funcionarios.filter(func => getVacationForDate(func.id, hojeStr));

    // Férias que começam ou terminam (retorno ao trabalho) nos próximos 7 dias
    const hojeZero = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
    const seteDias = new Date(hojeZero);
    seteDias.setDate(hojeZero.getDate() + 7);
    const proximasMudancasFerias = [];
    vacations.forEach(v => {
      const inicio = new Date(v.startDate + 'T00:00:00');
      const retorno = new Date(v.endDate + 'T00:00:00');
      retorno.setDate(retorno.getDate() + 1); // dia em que volta ao trabalho

      if (inicio > hojeZero && inicio <= seteDias) {
        proximasMudancasFerias.push({ userName: v.userName, tipo: 'saida', data: inicio });
      }
      if (retorno > hojeZero && retorno <= seteDias) {
        proximasMudancasFerias.push({ userName: v.userName, tipo: 'retorno', data: retorno });
      }
    });
    proximasMudancasFerias.sort((a, b) => a.data - b.data);

    return { totalInconsistencias, inconsistenciasPorFuncionario, funcionariosDeFerias, proximasMudancasFerias, totalFuncionarios: funcionarios.length };
  };

  // Renderização da tela de login
  if (showLogin) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4" style={{
        background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)'
      }}>
        <div className="w-full max-w-md">
          <div className="bg-white rounded-2xl shadow-2xl overflow-y-auto max-h-[95vh]">
            <div className="bg-gradient-to-r from-indigo-600 to-purple-600 p-6 text-white">
              <div className="flex items-center justify-center mb-2">
                <Clock className="w-12 h-12" />
              </div>
              <h1 className="text-2xl font-bold text-center">Controle de Ponto</h1>
              <p className="text-center text-indigo-100 text-sm mt-1">Sistema de Gestão de Horários</p>
              <p className="text-center text-indigo-200 text-[10px] mt-2 font-mono bg-black/20 rounded px-2 py-0.5 inline-block w-full">
                {APP_VERSION}
              </p>
            </div>
            
            {isLoading ? (
              <div className="p-6 text-center">
                <div className="inline-block w-8 h-8 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mb-3"></div>
                <p className="text-gray-600">Carregando dados...</p>
              </div>
            ) : loadError ? (
              <div className="p-6 text-center">
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3 mb-3 text-left">
                  <p className="font-semibold mb-1">Não foi possível carregar os dados</p>
                  <p>{loadError}</p>
                </div>
                <button
                  onClick={loadData}
                  className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-2.5 rounded-lg font-semibold hover:from-indigo-700 hover:to-purple-700 transition-all active:scale-95 shadow-lg"
                >
                  Tentar novamente
                </button>
              </div>
            ) : !showPasswordSetup ? (
              <div className="p-6">
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">E-mail</label>
                    <input
                      type="email"
                      value={loginEmail}
                      onChange={(e) => { setLoginEmail(e.target.value); setLoginError(''); }}
                      className="w-full px-4 py-2.5 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none transition-colors"
                      placeholder="seu@email.com"
                      autoCapitalize="none"
                      autoCorrect="off"
                      onKeyPress={(e) => e.key === 'Enter' && handleLogin()}
                    />
                  </div>
                  
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">Senha</label>
                    <div className="relative">
                      <input
                        type={showLoginPassword ? 'text' : 'password'}
                        value={loginPassword}
                        onChange={(e) => { setLoginPassword(e.target.value); setLoginError(''); }}
                        className="w-full px-4 py-2.5 pr-11 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none transition-colors"
                        placeholder="••••••••"
                        onKeyPress={(e) => e.key === 'Enter' && handleLogin()}
                      />
                      <button
                        type="button"
                        onClick={() => setShowLoginPassword(!showLoginPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        tabIndex={-1}
                      >
                        {showLoginPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                      </button>
                    </div>
                  </div>
                  
                  {loginError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-2.5">
                      {loginError}
                    </div>
                  )}
                  
                  <button
                    onClick={handleLogin}
                    className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-2.5 rounded-lg font-semibold hover:from-indigo-700 hover:to-purple-700 transition-all active:scale-95 shadow-lg"
                  >
                    <LogIn className="inline mr-2 w-5 h-5" />
                    Entrar
                  </button>
                </div>
                
                <div className="mt-4 pt-4 border-t border-gray-200 text-center text-xs text-gray-500">
                  <p>Primeiro acesso? Use a senha padrão: <strong>123456</strong></p>
                </div>
              </div>
            ) : (
              <div className="p-6">
                <h2 className="text-xl font-bold text-gray-800 mb-1">Primeiro Acesso</h2>
                <p className="text-gray-600 text-sm mb-4">Configure sua senha pessoal</p>
                
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">Nova Senha</label>
                    <div className="relative">
                      <input
                        type={showNewPassword ? 'text' : 'password'}
                        value={newPassword}
                        onChange={(e) => { setNewPassword(e.target.value); setPasswordError(''); }}
                        className="w-full px-4 py-2.5 pr-11 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none transition-colors"
                        placeholder="Mínimo 4 caracteres"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        tabIndex={-1}
                      >
                        {showNewPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                      </button>
                    </div>
                  </div>
                  
                  <div>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">Confirmar Senha</label>
                    <div className="relative">
                      <input
                        type={showConfirmPassword ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => { setConfirmPassword(e.target.value); setPasswordError(''); }}
                        className="w-full px-4 py-2.5 pr-11 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none transition-colors"
                        placeholder="Digite a senha novamente"
                        onKeyPress={(e) => e.key === 'Enter' && handlePasswordSetup()}
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        tabIndex={-1}
                      >
                        {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                      </button>
                    </div>
                  </div>
                  
                  {passwordError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-2.5">
                      {passwordError}
                    </div>
                  )}
                  
                  <div className="flex gap-3">
                    <button
                      onClick={() => {
                        setShowPasswordSetup(false);
                        setNewPassword('');
                        setConfirmPassword('');
                        setPasswordError('');
                      }}
                      className="flex-1 bg-gray-200 text-gray-700 py-2.5 rounded-lg font-semibold hover:bg-gray-300 transition-colors"
                    >
                      Cancelar
                    </button>
                    <button
                      onClick={handlePasswordSetup}
                      className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-2.5 rounded-lg font-semibold hover:from-indigo-700 hover:to-purple-700 transition-all"
                    >
                      Confirmar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Renderização do sistema principal
  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="bg-white shadow-sm border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-3 sm:py-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2 sm:space-x-3 min-w-0">
              <div className="bg-gradient-to-r from-indigo-600 to-purple-600 p-2 rounded-lg flex-shrink-0">
                <Clock className="w-5 h-5 sm:w-6 sm:h-6 text-white" />
              </div>
              <div className="min-w-0">
                <h1 className="text-base sm:text-2xl font-bold text-gray-900 truncate">Controle de Ponto</h1>
                <p className="text-xs sm:text-sm text-gray-600 truncate">
                  {currentUser?.name} ({currentUser?.profile === 'admin' ? 'Admin' : 'Funcionário'})
                </p>
              </div>
            </div>
            <button
              onClick={handleLogout}
              className="flex items-center gap-1 sm:gap-2 px-3 sm:px-4 py-2 bg-red-50 text-red-600 rounded-lg hover:bg-red-100 transition-colors font-medium flex-shrink-0"
            >
              <LogOut className="w-5 h-5" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        </div>
      </header>

      {/* Faixa de status offline — some sozinha quando volta a conexão e não há mais nada pendente */}
      {(!isOnline || offlineQueue.length > 0) && (
        <div className={`text-center text-xs sm:text-sm font-medium py-1.5 px-3 ${!isOnline ? 'bg-amber-500 text-white' : 'bg-blue-500 text-white'}`}>
          {!isOnline
            ? `📵 Sem conexão${offlineQueue.length > 0 ? ` — ${offlineQueue.length} registro(s) pendente(s)` : ''}`
            : isSyncingOffline
              ? 'Sincronizando registros pendentes...'
              : `${offlineQueue.length} registro(s) pendente(s) de sincronização`}
        </div>
      )}

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24">
        
        {/* Tela de Registro de Ponto */}
        {activeView === 'clock' && currentUser?.profile === 'employee' && (
          <div className="max-w-2xl mx-auto">
            <div className="bg-white rounded-2xl shadow-lg overflow-hidden">
              <div className="bg-gradient-to-r from-indigo-600 to-purple-600 p-5 sm:p-8 text-white text-center">
                <Clock className="w-14 h-14 sm:w-20 sm:h-20 mx-auto mb-3 sm:mb-4" />
                <h2 className="text-2xl sm:text-3xl font-bold mb-2">Registrar Ponto</h2>
                <p className="text-sm sm:text-lg text-indigo-100 capitalize">
                  {new Date().toLocaleDateString('pt-BR', { 
                    weekday: 'long', 
                    year: 'numeric', 
                    month: 'long', 
                    day: 'numeric' 
                  })}
                </p>
                <p className="text-3xl sm:text-4xl font-bold mt-3 sm:mt-4">
                  {new Date().toLocaleTimeString('pt-BR')}
                </p>
              </div>
              
              <div className="p-5 sm:p-8">
                <button
                  onClick={handleOpenClockModal}
                  disabled={isConfirmingClockIn}
                  className="w-full bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-5 sm:py-6 rounded-xl font-bold text-lg sm:text-xl hover:from-indigo-700 hover:to-purple-700 transition-all active:scale-95 shadow-lg disabled:opacity-60 disabled:pointer-events-none"
                >
                  {isConfirmingClockIn ? 'REGISTRANDO...' : 'REGISTRAR PONTO'}
                </button>
                
                {clockMessage && (
                  <div className={`mt-4 rounded-lg px-4 py-3 text-center font-semibold ${
                    clockMessage.error 
                      ? 'bg-red-50 border border-red-200 text-red-700' 
                      : 'bg-green-50 border border-green-200 text-green-700'
                  }`}>
                    {clockMessage.text}
                  </div>
                )}
                
                <div className="mt-6 sm:mt-8">
                  <h3 className="text-base sm:text-lg font-semibold text-gray-800 mb-3 sm:mb-4">Registros de Hoje</h3>
                  <div className="space-y-2">
                    {currentUser && [
                      ...timeRecords
                        .filter(r => r.userId === currentUser.id && r.date === new Date().toISOString().split('T')[0])
                        .map(r => ({ ...r, pendente: false })),
                      ...offlineQueue
                        .filter(r => r.userId === currentUser.id && r.date === new Date().toISOString().split('T')[0])
                        .map(r => ({ ...r, id: r.localId, pendente: true })),
                    ]
                      .sort((a, b) => new Date(a.datetime) - new Date(b.datetime))
                      .map(record => (
                        <div key={record.id} className={`p-3 sm:p-4 rounded-lg ${record.pendente ? 'bg-amber-50 border border-amber-200' : 'bg-gray-50'}`}>
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3">
                              <div className={`w-3 h-3 rounded-full ${record.type === 'entrada' ? 'bg-green-500' : 'bg-red-500'}`}></div>
                              <span className="font-semibold text-gray-700 capitalize">{record.type}</span>
                              {record.pendente && (
                                <span className="text-[10px] font-bold uppercase tracking-wide bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded">
                                  Pendente
                                </span>
                              )}
                            </div>
                            <span className="text-gray-600 font-mono">{record.time}</span>
                          </div>
                          {record.address && (
                            <p className="text-xs text-gray-500 mt-1 pl-6">📍 {record.address}</p>
                          )}
                          {record.pendente && (
                            <p className="text-xs text-amber-600 mt-1 pl-6">Aguardando conexão para sincronizar</p>
                          )}
                        </div>
                      ))}
                    {currentUser &&
                      timeRecords.filter(r => r.userId === currentUser.id && r.date === new Date().toISOString().split('T')[0]).length === 0 &&
                      offlineQueue.filter(r => r.userId === currentUser.id && r.date === new Date().toISOString().split('T')[0]).length === 0 && (
                      <p className="text-gray-500 text-center py-4">Nenhum registro hoje</p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tela "Meu Espelho de Ponto" (funcionário vê o próprio relatório) */}
        {activeView === 'myreport' && currentUser?.profile === 'employee' && (() => {
          const nomesMeses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
          const report = generateReportFor(currentUser.id, myReportMonth, myReportYear);
          return (
            <div>
              <h2 className="text-2xl font-bold text-gray-900 mb-6">Meu Espelho de Ponto</h2>

              <div className="bg-white rounded-xl shadow-lg p-6 mb-6">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Mês</label>
                    <select
                      value={myReportMonth}
                      onChange={(e) => setMyReportMonth(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                    >
                      {nomesMeses.slice(1).map((nome, idx) => (
                        <option key={idx} value={String(idx + 1).padStart(2, '0')}>{nome}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Ano</label>
                    <input
                      type="number"
                      value={myReportYear}
                      onChange={(e) => setMyReportYear(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {(() => {
                const espelhosParaAceitar = getMesesEspelhoParaAceitar();
                if (espelhosParaAceitar.length === 0) return null;
                return (
                  <div className="flex items-center gap-2 flex-wrap mb-6">
                    <span className="text-xs text-gray-400">Aguardando seu aceite:</span>
                    {espelhosParaAceitar.map((m) => {
                      const selecionado = m.mes === myReportMonth && m.ano === myReportYear;
                      return (
                        <button
                          key={`${m.ano}-${m.mes}`}
                          onClick={() => { setMyReportMonth(m.mes); setMyReportYear(m.ano); }}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                            selecionado
                              ? 'bg-emerald-500 text-white'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                          }`}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              {report && (
                <div>
                  <div className="bg-gradient-to-r from-indigo-600 to-purple-600 rounded-xl p-5 text-white mb-3">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <h3 className="text-xl font-bold">{nomesMeses[parseInt(myReportMonth)]} de {myReportYear}</h3>
                      <button
                        onClick={() => handleExportReportPDF(report, myReportMonth, myReportYear)}
                        className="flex items-center gap-1.5 bg-white/15 hover:bg-white/25 transition-colors px-3 py-1.5 rounded-lg text-sm font-medium flex-shrink-0"
                      >
                        <Download className="w-4 h-4" />
                        PDF
                      </button>
                    </div>
                    <div className="flex gap-3 mt-4">
                      <div className="flex-1 bg-white/10 rounded-lg p-3">
                        <p className="text-indigo-100 text-xs mb-0.5">Horas trabalhadas</p>
                        <p className="text-2xl font-bold">{formatHoras(report.totalHorasTrabalhadas)}</p>
                      </div>
                      <div className="flex-1 bg-white/10 rounded-lg p-3">
                        <p className="text-indigo-100 text-xs mb-0.5">Horas extras</p>
                        <p className={`text-2xl font-bold ${report.totalHorasExtras < 0 ? 'text-red-200' : 'text-green-200'}`}>
                          {formatHoras(report.totalHorasExtras)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {(() => {
                    const aceite = getAceite(currentUser.id, myReportMonth, myReportYear);
                    if (aceite) {
                      return (
                        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 mb-3 flex items-start gap-2">
                          <Lock className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                          <p className="text-sm text-emerald-800">
                            <strong>Espelho aceito</strong><br />
                            Você aceitou este espelho em {new Date(aceite.acceptedAt).toLocaleString('pt-BR')}. Fale com o administrador se precisar de alguma alteração.
                          </p>
                        </div>
                      );
                    }
                    if (!isMesEncerrado(myReportMonth, myReportYear)) return null;
                    const resultadoInc = generateInconsistencies(currentUser.id, myReportMonth, myReportYear);
                    const pendenciasCount = resultadoInc ? resultadoInc.inconsistencias.length : 0;
                    if (pendenciasCount > 0) {
                      return (
                        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-3">
                          <p className="text-sm text-amber-800 mb-2">
                            Você tem {pendenciasCount} {pendenciasCount === 1 ? 'pendência' : 'pendências'} neste mês. Resolva antes de aceitar o espelho.
                          </p>
                          <button
                            onClick={() => { setPendingMonth(myReportMonth); setPendingYear(myReportYear); setActiveView('mypendencias'); }}
                            className="text-xs font-semibold text-amber-700 underline"
                          >
                            Ver pendências
                          </button>
                        </div>
                      );
                    }
                    return (
                      <button
                        onClick={() => setConfirmAcceptEspelho(true)}
                        className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-600 to-teal-600 text-white py-3 rounded-xl font-bold mb-3 hover:from-emerald-700 hover:to-teal-700 transition-all"
                      >
                        <ShieldCheck className="w-5 h-5" />
                        Aceitar espelho deste mês
                      </button>
                    );
                  })()}

                  <div className="space-y-2">
                    {report.dias.map((dia) => {
                      const diaSemana = getDiaSemana(dia.date);
                      const semNadaEspecial = dia.status === 'sem-registro' && !dia.isHoliday && !dia.isVacation && !dia.temAtestado;

                      if (diaSemana.isFimDeSemana && semNadaEspecial) {
                        return (
                          <div key={dia.date} className="px-4 py-1.5 text-xs text-gray-300 flex items-center justify-between">
                            <span>{diaSemana.nome}, {formatDate(dia.date)}</span>
                            <span>fim de semana</span>
                          </div>
                        );
                      }

                      return (
                        <div key={dia.date} className="bg-white rounded-xl shadow-sm border border-gray-100 p-4">
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-gray-900">{diaSemana.nome}, {formatDate(dia.date)}</p>
                              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                {dia.isManuallyAdjusted && (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedAdjustmentKey(k => k === `myreport-${dia.date}` ? null : `myreport-${dia.date}`)}
                                    className="p-0.5 -m-0.5"
                                    aria-label="Ver motivo do ajuste"
                                  >
                                    <Wrench className="w-4 h-4 text-indigo-500" />
                                  </button>
                                )}
                                {dia.temAtestado && (
                                  <span title={`Atestado médico: ${dia.atestadoHoras}h`}>
                                    <Stethoscope className="w-4 h-4 text-rose-500" />
                                  </span>
                                )}
                                {dia.temAbono && (
                                  <span title={`Horas abonadas: ${dia.abonoHoras}h`}>
                                    <HandCoins className="w-4 h-4 text-emerald-500" />
                                  </span>
                                )}
                                {dia.isHoliday && (
                                  <span title="Feriado">
                                    <PartyPopper className="w-4 h-4 text-amber-500" />
                                  </span>
                                )}
                                {dia.isVacation && (
                                  <span title="Férias">
                                    <Palmtree className="w-4 h-4 text-teal-500" />
                                  </span>
                                )}
                              </div>
                              {dia.isManuallyAdjusted && expandedAdjustmentKey === `myreport-${dia.date}` && (
                                <p className="text-xs text-indigo-600 bg-indigo-50 rounded-lg px-2 py-1.5 mt-1.5">
                                  {dia.adjustmentReason || 'Ajuste manual, sem motivo registrado.'}
                                </p>
                              )}
                            </div>
                          </div>

                          {dia.status !== 'sem-registro' ? (
                            <div className="flex items-center gap-1 text-sm font-mono text-gray-600 mb-3 flex-wrap">
                              <span className="bg-gray-50 px-2 py-1 rounded">{formatHoraCurta(dia.entrada)}</span>
                              {dia.inicioIntervalo && (
                                <>
                                  <span className="text-gray-300">→</span>
                                  <span className="bg-gray-50 px-2 py-1 rounded text-gray-400">
                                    {formatHoraCurta(dia.inicioIntervalo)}–{formatHoraCurta(dia.fimIntervalo)}
                                  </span>
                                </>
                              )}
                              <span className="text-gray-300">→</span>
                              <span className="bg-gray-50 px-2 py-1 rounded">{formatHoraCurta(dia.saida)}</span>
                            </div>
                          ) : (
                            <p className="text-sm text-gray-300 mb-3">
                              {dia.isVacation ? 'Férias' : dia.isHoliday ? 'Feriado' : dia.temAtestado ? 'Atestado médico' : 'Sem marcação'}
                            </p>
                          )}

                          <div className="flex items-center justify-between text-sm pt-2 border-t border-gray-50">
                            <span className="text-gray-500">
                              {dia.status === 'incompleto' ? (
                                <span className="text-amber-600 font-medium">Incompleto</span>
                              ) : (
                                <>Trabalhadas: <strong className="text-gray-700">{formatHoras(dia.horasTrabalhadas)}</strong></>
                              )}
                            </span>
                            {dia.status !== 'incompleto' && dia.horasExtras !== null && (
                              <span className={`font-semibold ${
                                dia.horasExtras < 0 ? 'text-red-600' : dia.horasExtras > 0 ? 'text-green-600' : 'text-gray-400'
                              }`}>
                                {dia.horasExtras > 0 ? '+' : ''}{formatHoras(dia.horasExtras)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* Tela "Minhas Pendências" (funcionário corrige as próprias inconsistências) */}
        {activeView === 'mypendencias' && currentUser?.profile === 'employee' && (() => {
          const nomesMeses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
          const resultado = generateInconsistencies(currentUser.id, pendingMonth, pendingYear);
          return (
            <div>
              <h2 className="text-2xl font-bold text-gray-900 mb-2">Minhas Pendências</h2>
              <p className="text-sm text-gray-500 mb-6">Corrija dias com marcação incompleta. A correção fica pendente até o administrador aprovar.</p>

              <div className="bg-white rounded-xl shadow-lg p-6 mb-3">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Mês</label>
                    <select
                      value={pendingMonth}
                      onChange={(e) => setPendingMonth(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                    >
                      {nomesMeses.slice(1).map((nome, idx) => (
                        <option key={idx} value={String(idx + 1).padStart(2, '0')}>{nome}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Ano</label>
                    <input
                      type="number"
                      value={pendingYear}
                      onChange={(e) => setPendingYear(e.target.value)}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {(() => {
                const mesesComPendencia = getMesesComPendencia();
                if (mesesComPendencia.length === 0) return null;
                return (
                  <div className="flex items-center gap-2 flex-wrap mb-6">
                    <span className="text-xs text-gray-400">Tem pendência em:</span>
                    {mesesComPendencia.map((m) => {
                      const selecionado = m.mes === pendingMonth && m.ano === pendingYear;
                      return (
                        <button
                          key={`${m.ano}-${m.mes}`}
                          onClick={() => { setPendingMonth(m.mes); setPendingYear(m.ano); }}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                            selecionado
                              ? 'bg-amber-500 text-white'
                              : 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100'
                          }`}
                        >
                          {m.label} ({m.count})
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              {resultado && (
                resultado.inconsistencias.length === 0 ? (
                  <div className="bg-white rounded-xl shadow-lg p-6">
                    <p className="text-center text-gray-500 py-2">
                      ✅ Nenhuma pendência em {nomesMeses[parseInt(pendingMonth)]} de {pendingYear}.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {resultado.inconsistencias.map((inc) => {
                      const resolvivel = inc.status === 'incompleto' || inc.status === 'sem-registro';
                      const correcao = correcoesPendentes.find(c => c.userId === currentUser.id && c.date === inc.date);

                      return (
                        <div key={inc.date} className="bg-white rounded-xl shadow-sm border border-amber-200 p-4">
                          <div className="flex items-center justify-between mb-2 gap-2">
                            <h4 className="font-semibold text-gray-900">
                              {formatDate(inc.date)} — {inc.diaSemana.nome}
                            </h4>
                            {resolvivel && (!correcao || correcao.status === 'rejeitado') && (
                              <button
                                onClick={() => openMyCorrectionModal(inc)}
                                className="px-3 py-1.5 bg-indigo-600 text-white text-xs font-semibold rounded-lg hover:bg-indigo-700 transition-colors flex-shrink-0"
                              >
                                {correcao?.status === 'rejeitado' ? 'Corrigir novamente' : 'Corrigir'}
                              </button>
                            )}
                          </div>
                          <p className="text-sm text-amber-800 mb-2">{inc.motivo}</p>
                          <div className="flex flex-wrap gap-3 text-xs text-gray-600 font-mono mb-1">
                            <span>Entrada: {formatHoraCurta(inc.entrada)}</span>
                            <span>Início intervalo: {formatHoraCurta(inc.inicioIntervalo)}</span>
                            <span>Fim intervalo: {formatHoraCurta(inc.fimIntervalo)}</span>
                            <span>Saída: {formatHoraCurta(inc.saida)}</span>
                          </div>

                          {!resolvivel && (
                            <div className="mt-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs text-gray-600">
                              Esse tipo de pendência não pode ser corrigido por aqui — fale com o administrador.
                            </div>
                          )}

                          {resolvivel && correcao?.status === 'pendente' && (
                            <div className="mt-2 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2 flex items-center gap-1.5 text-xs text-indigo-700 font-semibold">
                              <Hourglass className="w-3.5 h-3.5 flex-shrink-0" />
                              Correção enviada — aguardando aprovação
                            </div>
                          )}

                          {resolvivel && correcao?.status === 'rejeitado' && (
                            <div className="mt-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-700">
                              <p className="font-semibold mb-0.5">Correção rejeitada</p>
                              {correcao.rejectionReason && <p>{correcao.rejectionReason}</p>}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          );
        })()}

        {/* Tela de Início */}
        {activeView === 'home' && currentUser?.profile === 'admin' && (() => {
          const resumo = getHomeSummary();
          const hoje = new Date();
          const nomesMeses = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
          const alertasDisparados = getAlertsWithStatus().filter(a => a.disparado);
          const avisosInconsAtingidos = inconsistencyAlerts.filter(a => contarInconsistenciasRecentes(a.userId) >= a.threshold);

          const Tile = ({ onClick, Icon, iconColor, value, label, alerta, span2 }) => (
            <button
              onClick={onClick}
              className={`text-left rounded-xl p-3.5 border transition-colors ${span2 ? 'col-span-2' : ''} ${
                alerta ? 'bg-red-50 border-red-200 hover:bg-red-100' : 'bg-white border-gray-100 shadow-sm hover:bg-gray-50'
              }`}
            >
              <div className="flex items-center gap-2">
                <Icon className={`w-5 h-5 flex-shrink-0 ${alerta ? 'text-red-500' : iconColor}`} />
                {value !== undefined && (
                  <span className={`text-xl font-bold leading-none ${alerta ? 'text-red-600' : 'text-gray-900'}`}>{value}</span>
                )}
              </div>
              <p className={`text-xs mt-1 truncate ${alerta ? 'text-red-700 font-medium' : 'text-gray-500'}`}>{label}</p>
            </button>
          );

          return (
            <div>
              <div className="flex items-baseline justify-between mb-4">
                <h2 className="text-xl font-bold text-gray-900">Olá, {currentUser.name.split(' ')[0]}</h2>
                <p className="text-gray-400 text-sm">{nomesMeses[hoje.getMonth()]}/{hoje.getFullYear()}</p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <Tile
                  onClick={() => {
                    const afetados = getFuncionariosComInconsistenciaRecente();
                    if (afetados.length === 1) {
                      setInconsistencyUser(afetados[0].userId);
                      setInconsistencyMonth(afetados[0].meses[0].mes);
                      setInconsistencyYear(afetados[0].meses[0].ano);
                    } else {
                      const hojeNav = new Date();
                      setInconsistencyUser('');
                      setInconsistencyMonth(String(hojeNav.getMonth() + 1).padStart(2, '0'));
                      setInconsistencyYear(String(hojeNav.getFullYear()));
                    }
                    setActiveView('inconsistencies');
                  }}
                  Icon={AlertTriangle}
                  iconColor="text-green-500"
                  value={resumo.totalInconsistencias}
                  label="Inconsistências"
                  alerta={resumo.totalInconsistencias > 0}
                />
                <Tile
                  onClick={() => {
                    const pendentes = correcoesPendentes.filter(c => c.status === 'pendente');
                    const funcionariosUnicos = [...new Set(pendentes.map(c => c.userId))];
                    if (funcionariosUnicos.length === 1) {
                      const doFuncionario = pendentes.filter(c => c.userId === funcionariosUnicos[0]);
                      const hojeNav = new Date(doFuncionario[0].date + 'T00:00:00');
                      setInconsistencyMonth(String(hojeNav.getMonth() + 1).padStart(2, '0'));
                      setInconsistencyYear(String(hojeNav.getFullYear()));
                      setInconsistencyUser(funcionariosUnicos[0]);
                    } else {
                      setInconsistencyUser('');
                    }
                    setActiveView('inconsistencies');
                  }}
                  Icon={Hourglass}
                  iconColor="text-indigo-500"
                  value={correcoesPendentes.filter(c => c.status === 'pendente').length}
                  label="Correções p/ aprovar"
                  alerta={correcoesPendentes.some(c => c.status === 'pendente')}
                />
                <Tile
                  onClick={() => {
                    const hoje = new Date();
                    const refDate = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
                    const refMonth = refDate.getMonth() + 1;
                    const refYear = refDate.getFullYear();
                    const pendentes = users.filter(u => u.profile === 'employee' && !aceitesEspelho.some(a => a.userId === u.id && a.month === refMonth && a.year === refYear));
                    if (pendentes.length > 0) {
                      setReportUser(pendentes[0].id);
                      setReportMonth(String(refMonth).padStart(2, '0'));
                      setReportYear(String(refYear));
                    }
                    setActiveView('report');
                  }}
                  Icon={ShieldCheck}
                  iconColor="text-emerald-500"
                  value={(() => {
                    const hoje = new Date();
                    const refDate = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
                    const refMonth = refDate.getMonth() + 1;
                    const refYear = refDate.getFullYear();
                    return users.filter(u => u.profile === 'employee' && !aceitesEspelho.some(a => a.userId === u.id && a.month === refMonth && a.year === refYear)).length;
                  })()}
                  label="Espelhos p/ aceitar (mês passado)"
                />
                <Tile
                  onClick={() => setActiveView('vacations')}
                  Icon={Palmtree}
                  iconColor="text-teal-500"
                  value={resumo.funcionariosDeFerias.length}
                  label={resumo.funcionariosDeFerias.length > 0 ? resumo.funcionariosDeFerias.map(f => f.name).join(', ') : 'De férias agora'}
                />
                <Tile
                  onClick={() => setActiveView('alerts')}
                  Icon={AlertTriangle}
                  iconColor="text-gray-400"
                  value={alertasDisparados.length}
                  label="Alertas de hora extra"
                  alerta={alertasDisparados.length > 0}
                />
                <Tile
                  onClick={() => setActiveView('inconsistencyAlerts')}
                  Icon={Mail}
                  iconColor="text-indigo-500"
                  value={inconsistencyAlerts.length}
                  label="Avisos por e-mail"
                  alerta={avisosInconsAtingidos.length > 0}
                />
                <Tile
                  onClick={() => setActiveView('users')}
                  Icon={Users}
                  iconColor="text-blue-600"
                  value={resumo.totalFuncionarios}
                  label="Funcionários"
                />
                <Tile
                  onClick={() => setActiveView('vacations')}
                  Icon={CalendarClock}
                  iconColor={resumo.proximasMudancasFerias.length > 0 ? 'text-amber-500' : 'text-gray-400'}
                  value={resumo.proximasMudancasFerias.length}
                  label={
                    resumo.proximasMudancasFerias.length > 0
                      ? resumo.proximasMudancasFerias
                          .map(e => `${e.userName} ${e.tipo === 'saida' ? 'sai' : 'volta'} dia ${e.data.getDate()}`)
                          .join(', ')
                      : 'Sem mudanças de férias na semana'
                  }
                  span2
                />
              </div>
            </div>
          );
        })()}

        {/* Tela de Gerenciamento de Usuários */}
        {activeView === 'users' && currentUser?.profile === 'admin' && (
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-bold text-gray-900">Usuários</h2>
              <button
                onClick={() => setShowUserForm(true)}
                className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium"
              >
                <Plus className="w-5 h-5" />
                Novo
              </button>
            </div>

            <div className="flex flex-wrap gap-2 mb-4">
              <button
                onClick={handleExportBackup}
                className="flex items-center gap-2 px-3 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-sm font-medium"
              >
                <Download className="w-4 h-4" />
                Baixar backup (.json)
              </button>
              <label className="flex items-center gap-2 px-3 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors text-sm font-medium cursor-pointer">
                <Save className="w-4 h-4" />
                Importar backup
                <input type="file" accept=".json" onChange={handleImportBackup} className="hidden" />
              </label>
            </div>

            <div className="relative mb-4">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={userSearchQuery}
                onChange={(e) => setUserSearchQuery(e.target.value)}
                placeholder="Buscar por nome ou e-mail..."
                className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
              />
            </div>

            <div className="space-y-2">
              {users
                .filter(u =>
                  u.name.toLowerCase().includes(userSearchQuery.toLowerCase()) ||
                  u.email.toLowerCase().includes(userSearchQuery.toLowerCase())
                )
                .map(user => (
                  <div key={user.id} className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 flex items-center gap-3 relative">
                    <div className={`w-11 h-11 rounded-full flex items-center justify-center text-white font-semibold flex-shrink-0 ${
                      user.profile === 'admin' ? 'bg-purple-500' : 'bg-blue-500'
                    }`}>
                      {user.name.trim().charAt(0).toUpperCase()}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-gray-900 truncate">{user.name}</p>
                      <p className="text-sm text-gray-500 truncate">{user.email}</p>
                      <span className={`inline-flex mt-1 px-2 py-0.5 rounded-full text-xs font-semibold ${
                        user.profile === 'admin'
                          ? 'bg-purple-100 text-purple-700'
                          : 'bg-blue-100 text-blue-700'
                      }`}>
                        {user.profile === 'admin' ? 'Administrador' : 'Funcionário'}
                      </span>
                    </div>

                    <button
                      onClick={() => setUserMenuOpenId(userMenuOpenId === user.id ? null : user.id)}
                      className="p-2.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors flex-shrink-0"
                      title="Mais opções"
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                        <circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none" />
                        <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                        <circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none" />
                      </svg>
                    </button>

                    {userMenuOpenId === user.id && (
                      <>
                        <div className="fixed inset-0 z-30" onClick={() => setUserMenuOpenId(null)}></div>
                        <div className="absolute right-4 top-14 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-48 z-40">
                          <button
                            onClick={() => { handleEditUser(user); setUserMenuOpenId(null); }}
                            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                          >
                            <Edit2 className="w-4 h-4 text-blue-600" />
                            Editar dados
                          </button>
                          <button
                            onClick={() => { setConfirmResetPasswordUser(user); setUserMenuOpenId(null); }}
                            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                          >
                            <Wrench className="w-4 h-4 text-amber-600" />
                            Resetar senha
                          </button>
                          <div className="border-t border-gray-100 my-1"></div>
                          <button
                            onClick={() => { setUserMenuOpenId(null); handleDeleteUser(user.id); }}
                            disabled={user.email === 'admin@admin.com'}
                            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 transition-colors disabled:opacity-40 disabled:hover:bg-transparent"
                          >
                            <Trash2 className="w-4 h-4" />
                            Excluir
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}

              {users.filter(u =>
                u.name.toLowerCase().includes(userSearchQuery.toLowerCase()) ||
                u.email.toLowerCase().includes(userSearchQuery.toLowerCase())
              ).length === 0 && (
                <div className="bg-white rounded-xl shadow-sm p-8 text-center text-gray-500">
                  Nenhum usuário encontrado
                </div>
              )}
            </div>

            {/* Modal de cadastro/edição de usuário */}
            {(showUserForm || editingUser) && (
              <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
                <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[90vh] overflow-y-auto">
                  <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
                    <h3 className="text-lg font-bold text-gray-900">
                      {editingUser ? 'Editar Usuário' : 'Cadastrar Novo Usuário'}
                    </h3>
                    <button
                      onClick={() => { setShowUserForm(false); setEditingUser(null); setNewUser({ name: '', email: '', profile: 'employee' }); }}
                      className="p-1 text-gray-400 hover:text-gray-600"
                    >
                      <X className="w-6 h-6" />
                    </button>
                  </div>

                  <div className="p-5 space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Nome</label>
                      <input
                        type="text"
                        value={editingUser ? editingUser.name : newUser.name}
                        onChange={(e) => editingUser
                          ? setEditingUser({ ...editingUser, name: e.target.value })
                          : setNewUser({ ...newUser, name: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        placeholder="Nome completo"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">E-mail</label>
                      <input
                        type="email"
                        value={editingUser ? editingUser.email : newUser.email}
                        onChange={(e) => editingUser
                          ? setEditingUser({ ...editingUser, email: e.target.value })
                          : setNewUser({ ...newUser, email: e.target.value })}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        placeholder="email@exemplo.com"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Perfil</label>
                      <select
                        value={editingUser ? editingUser.profile : newUser.profile}
                        onChange={(e) => editingUser
                          ? setEditingUser({ ...editingUser, profile: e.target.value })
                          : setNewUser({ ...newUser, profile: e.target.value })}
                        disabled={editingUser && editingUser.email === 'admin@admin.com'}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                      >
                        <option value="employee">Funcionário</option>
                        <option value="admin">Administrador</option>
                      </select>
                    </div>

                    <div className="flex gap-3 pt-2">
                      <button
                        onClick={() => { setShowUserForm(false); setEditingUser(null); setNewUser({ name: '', email: '', profile: 'employee' }); }}
                        className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                      >
                        Cancelar
                      </button>
                      <button
                        onClick={editingUser ? handleSaveEdit : handleAddUser}
                        className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all"
                      >
                        {editingUser ? 'Salvar alterações' : 'Cadastrar'}
                      </button>
                    </div>
                    {!editingUser && (
                      <p className="text-xs text-gray-400 text-center">
                        A pessoa entra pela primeira vez com a senha padrão 123456 e cria a senha dela.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tela de Relatórios */}
        {activeView === 'report' && currentUser?.profile === 'admin' && (
          <div>
            <h2 className="text-2xl font-bold text-gray-900 mb-6">Relatório de Ponto</h2>
            
            <div className="bg-white rounded-xl shadow-lg p-6 mb-6">
              <h3 className="text-lg font-semibold text-gray-800 mb-4">Gerar Relatório</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Funcionário</label>
                  <select
                    value={reportUser}
                    onChange={(e) => setReportUser(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Selecione...</option>
                    {users.filter(u => u.profile === 'employee').map(user => (
                      <option key={user.id} value={user.id}>{user.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Mês</label>
                  <select
                    value={reportMonth}
                    onChange={(e) => setReportMonth(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="01">Janeiro</option>
                    <option value="02">Fevereiro</option>
                    <option value="03">Março</option>
                    <option value="04">Abril</option>
                    <option value="05">Maio</option>
                    <option value="06">Junho</option>
                    <option value="07">Julho</option>
                    <option value="08">Agosto</option>
                    <option value="09">Setembro</option>
                    <option value="10">Outubro</option>
                    <option value="11">Novembro</option>
                    <option value="12">Dezembro</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Ano</label>
                  <input
                    type="number"
                    value={reportYear}
                    onChange={(e) => setReportYear(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                    placeholder="2026"
                  />
                </div>
              </div>
            </div>

            {!reportUser ? (
              <div className="bg-white rounded-xl shadow-lg p-8 text-center text-gray-500">
                Selecione um funcionário para gerar o relatório.
              </div>
            ) : (() => {
              const report = generateReport();
              if (!report) return null;
              const nomesMeses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
              return (
                <div>
                  <div className="bg-gradient-to-r from-indigo-600 to-purple-600 rounded-xl p-5 text-white mb-3">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <h3 className="text-xl font-bold">{report.user.name}</h3>
                      <button
                        onClick={() => handleExportReportPDF(report, reportMonth, reportYear)}
                        className="flex items-center gap-1.5 bg-white/15 hover:bg-white/25 transition-colors px-3 py-1.5 rounded-lg text-sm font-medium flex-shrink-0"
                      >
                        <Download className="w-4 h-4" />
                        PDF
                      </button>
                    </div>
                    <p className="text-indigo-100 text-sm mb-4">
                      {nomesMeses[parseInt(reportMonth)]} de {reportYear}
                    </p>
                    <div className="flex gap-3">
                      <div className="flex-1 bg-white/10 rounded-lg p-3">
                        <p className="text-indigo-100 text-xs mb-0.5">Horas trabalhadas</p>
                        <p className="text-2xl font-bold">{formatHoras(report.totalHorasTrabalhadas)}</p>
                      </div>
                      <div className="flex-1 bg-white/10 rounded-lg p-3">
                        <p className="text-indigo-100 text-xs mb-0.5">Horas extras</p>
                        <p className={`text-2xl font-bold ${report.totalHorasExtras < 0 ? 'text-red-200' : 'text-green-200'}`}>
                          {formatHoras(report.totalHorasExtras)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {(() => {
                    const aceite = getAceite(reportUser, reportMonth, reportYear);
                    if (!aceite) return null;
                    return (
                      <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 mb-3 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2 min-w-0">
                          <Lock className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
                          <p className="text-sm text-emerald-800">
                            <strong>Espelho aceito e travado</strong><br />
                            Aceito por {report.user.name} em {new Date(aceite.acceptedAt).toLocaleString('pt-BR')}
                          </p>
                        </div>
                        <button
                          onClick={() => openReopenEspelhoModal(aceite, report.user.name)}
                          className="flex items-center gap-1.5 bg-white border border-emerald-300 text-emerald-700 text-xs font-semibold px-3 py-1.5 rounded-lg hover:bg-emerald-100 transition-colors flex-shrink-0"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          Reabrir
                        </button>
                      </div>
                    );
                  })()}

                  <div className="space-y-2">
                    {(() => { const mesTravado = isMonthLocked(reportUser, reportMonth, reportYear); return report.dias.map((dia) => {
                      const diaSemana = getDiaSemana(dia.date);
                      const inconsistente = isDiaInconsistente(dia, diaSemana);
                      const semNadaEspecial = dia.status === 'sem-registro' && !dia.isHoliday && !dia.isVacation && !dia.temAtestado;

                      // Fim de semana comum, sem nenhum registro ou marcação especial:
                      // vira uma linha fina, pra não poluir a tela com ~9 dias vazios por mês.
                      if (diaSemana.isFimDeSemana && semNadaEspecial) {
                        return (
                          <div
                            key={dia.date}
                            onClick={() => openResolveModal(dia, reportUser)}
                            className="px-4 py-1.5 text-xs text-gray-300 flex items-center justify-between cursor-pointer active:text-gray-400"
                          >
                            <span>{diaSemana.nome}, {formatDate(dia.date)}</span>
                            <span>fim de semana</span>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={dia.date}
                          onClick={() => !mesTravado && openResolveModal(dia, reportUser)}
                          className={`bg-white rounded-xl shadow-sm border p-4 transition-colors ${
                            inconsistente ? 'border-red-200' : 'border-gray-100'
                          } ${mesTravado ? '' : 'cursor-pointer active:bg-gray-50'}`}
                        >
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-gray-900">
                                {diaSemana.nome}, {formatDate(dia.date)}
                              </p>
                              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                {dia.isManuallyAdjusted && (
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); setExpandedAdjustmentKey(k => k === `report-${dia.date}` ? null : `report-${dia.date}`); }}
                                    className="p-0.5 -m-0.5"
                                    aria-label="Ver motivo do ajuste"
                                  >
                                    <Wrench className="w-4 h-4 text-indigo-500" />
                                  </button>
                                )}
                                {dia.temAtestado && (
                                  <span title={`Atestado médico: ${dia.atestadoHoras}h — ${dia.atestadoJustificativa || ''}`}>
                                    <Stethoscope className="w-4 h-4 text-rose-500" />
                                  </span>
                                )}
                                {dia.temAbono && (
                                  <span title={`Horas abonadas: ${dia.abonoHoras}h — ${dia.abonoJustificativa || ''}`}>
                                    <HandCoins className="w-4 h-4 text-emerald-500" />
                                  </span>
                                )}
                                {dia.isHoliday && (
                                  <span title={`Feriado: ${dia.holidayDescription || ''}`}>
                                    <PartyPopper className="w-4 h-4 text-amber-500" />
                                  </span>
                                )}
                                {dia.isVacation && (
                                  <span title={`Férias: ${formatDate(dia.vacationRange.start)} a ${formatDate(dia.vacationRange.end)}`}>
                                    <Palmtree className="w-4 h-4 text-teal-500" />
                                  </span>
                                )}
                                {inconsistente && (
                                  <span title="Inconsistência">
                                    <AlertTriangle className="w-4 h-4 text-red-500" />
                                  </span>
                                )}
                              </div>
                              {dia.isManuallyAdjusted && expandedAdjustmentKey === `report-${dia.date}` && (
                                <p className="text-xs text-indigo-600 bg-indigo-50 rounded-lg px-2 py-1.5 mt-1.5">
                                  {dia.adjustmentReason || 'Ajuste manual, sem motivo registrado.'}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-2 flex-shrink-0">
                              {dia.status !== 'sem-registro' && !mesTravado && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteDia({
                                      userId: reportUser,
                                      userName: report.user.name,
                                      date: dia.date,
                                      dateLabel: `${diaSemana.nome}, ${formatDate(dia.date)}`,
                                    });
                                  }}
                                  className="p-1 -m-1 text-gray-300 hover:text-red-500"
                                  aria-label="Excluir lançamentos do dia"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                              {mesTravado ? (
                                <Lock className="w-4 h-4 text-emerald-400 mt-1" />
                              ) : (
                                <Edit2 className="w-4 h-4 text-gray-300 mt-1" />
                              )}
                            </div>
                          </div>

                          {dia.status !== 'sem-registro' ? (
                            <div className="flex items-center gap-1 text-sm font-mono text-gray-600 mb-1 flex-wrap">
                              <span className="bg-gray-50 px-2 py-1 rounded">{formatHoraCurta(dia.entrada)}</span>
                              {dia.inicioIntervalo && (
                                <>
                                  <span className="text-gray-300">→</span>
                                  <span className="bg-gray-50 px-2 py-1 rounded text-gray-400">
                                    {formatHoraCurta(dia.inicioIntervalo)}–{formatHoraCurta(dia.fimIntervalo)}
                                  </span>
                                </>
                              )}
                              <span className="text-gray-300">→</span>
                              <span className="bg-gray-50 px-2 py-1 rounded">{formatHoraCurta(dia.saida)}</span>
                            </div>
                          ) : (
                            <p className="text-sm text-gray-300 mb-3">
                              {dia.isVacation ? 'Férias' : dia.isHoliday ? 'Feriado' : dia.temAtestado ? 'Atestado médico' : 'Sem marcação'}
                            </p>
                          )}

                          {(dia.entradaAddress || dia.inicioIntervaloAddress || dia.fimIntervaloAddress || dia.saidaAddress) && (
                            <div className="text-xs text-gray-400 mb-3 space-y-0.5">
                              {dia.entradaAddress && <p>📍 Entrada: {dia.entradaAddress}</p>}
                              {dia.inicioIntervaloAddress && <p>📍 Início intervalo: {dia.inicioIntervaloAddress}</p>}
                              {dia.fimIntervaloAddress && <p>📍 Fim intervalo: {dia.fimIntervaloAddress}</p>}
                              {dia.saidaAddress && <p>📍 Saída: {dia.saidaAddress}</p>}
                            </div>
                          )}

                          <div className="flex items-center justify-between text-sm pt-2 border-t border-gray-50">
                            <span className="text-gray-500">
                              {dia.status === 'incompleto' ? (
                                <span className="text-amber-600 font-medium">Incompleto</span>
                              ) : (
                                <>Trabalhadas: <strong className="text-gray-700">{formatHoras(dia.horasTrabalhadas)}</strong></>
                              )}
                            </span>
                            {dia.status !== 'incompleto' && dia.horasExtras !== null && (
                              <span className={`font-semibold ${
                                dia.horasExtras < 0 ? 'text-red-600' : dia.horasExtras > 0 ? 'text-green-600' : 'text-gray-400'
                              }`}>
                                {dia.horasExtras > 0 ? '+' : ''}{formatHoras(dia.horasExtras)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    }); })()}
                  </div>

                  <p className="text-xs text-gray-400 text-center mt-4 px-4">
                    Dias com 2 marcações consideram 1h de intervalo automática. Dias com 1 ou 3 marcações ficam "incompletos" e não entram no total. Toque em qualquer dia para ajustar.
                  </p>
                </div>
              );
            })()}
          </div>
        )}

        {/* Tela de Inconsistências */}
        {activeView === 'inconsistencies' && currentUser?.profile === 'admin' && (
          <div>
            <h2 className="text-2xl font-bold text-gray-900 mb-6">Inconsistências</h2>

            <div className="bg-white rounded-xl shadow-lg p-6 mb-6">
              <h3 className="text-lg font-semibold text-gray-800 mb-4">Buscar Inconsistências</h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Funcionário</label>
                  <select
                    value={inconsistencyUser}
                    onChange={(e) => setInconsistencyUser(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Selecione...</option>
                    {users.filter(u => u.profile === 'employee').map(user => (
                      <option key={user.id} value={user.id}>{user.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Mês</label>
                  <select
                    value={inconsistencyMonth}
                    onChange={(e) => setInconsistencyMonth(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="01">Janeiro</option>
                    <option value="02">Fevereiro</option>
                    <option value="03">Março</option>
                    <option value="04">Abril</option>
                    <option value="05">Maio</option>
                    <option value="06">Junho</option>
                    <option value="07">Julho</option>
                    <option value="08">Agosto</option>
                    <option value="09">Setembro</option>
                    <option value="10">Outubro</option>
                    <option value="11">Novembro</option>
                    <option value="12">Dezembro</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Ano</label>
                  <input
                    type="number"
                    value={inconsistencyYear}
                    onChange={(e) => setInconsistencyYear(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                    placeholder="2026"
                  />
                </div>
              </div>
            </div>

            {!inconsistencyUser ? (() => {
              const afetados = getFuncionariosComInconsistenciaRecente();
              return (
                <div className="bg-white rounded-xl shadow-lg p-6">
                  {afetados.length === 0 ? (
                    <p className="text-center text-gray-500 py-2">
                      ✅ Nenhuma inconsistência nos últimos 3 meses. Selecione um funcionário acima para conferir mesmo assim.
                    </p>
                  ) : (
                    <>
                      <p className="text-sm text-gray-500 mb-3">Funcionários com inconsistência nos últimos 3 meses:</p>
                      <div className="space-y-2">
                        {afetados.map(f => (
                          <button
                            key={f.userId}
                            onClick={() => {
                              setInconsistencyUser(f.userId);
                              setInconsistencyMonth(f.meses[0].mes);
                              setInconsistencyYear(f.meses[0].ano);
                            }}
                            className="w-full bg-red-50 border border-red-200 hover:bg-red-100 transition-colors rounded-lg px-4 py-3 text-left"
                          >
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="font-medium text-gray-900">{f.userName}</span>
                              <span className="text-red-600 text-sm font-semibold">{f.total} {f.total > 1 ? 'inconsistências' : 'inconsistência'}</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {f.meses.map(m => (
                                <span key={`${m.ano}-${m.mes}`} className="text-[11px] font-semibold bg-white border border-red-200 text-red-600 rounded-full px-2 py-0.5">
                                  {m.label} ({m.count})
                                </span>
                              ))}
                            </div>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              );
            })() : (() => {
              const resultado = generateInconsistencies();
              if (!resultado) return null;
              const nomesMeses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
              const mesesComInconsistencia = getMesesComInconsistencia(inconsistencyUser);
              return (
                <div>
                  {mesesComInconsistencia.length > 0 && (
                    <div className="flex items-center gap-2 flex-wrap mb-3">
                      <span className="text-xs text-gray-400">Tem inconsistência em:</span>
                      {mesesComInconsistencia.map((m) => {
                        const selecionado = m.mes === inconsistencyMonth && m.ano === inconsistencyYear;
                        return (
                          <button
                            key={`${m.ano}-${m.mes}`}
                            onClick={() => { setInconsistencyMonth(m.mes); setInconsistencyYear(m.ano); }}
                            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                              selecionado
                                ? 'bg-red-500 text-white'
                                : 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                            }`}
                          >
                            {m.label} ({m.count})
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <div className="bg-white rounded-xl shadow-lg overflow-hidden">
                  <div className="bg-gradient-to-r from-amber-500 to-orange-500 p-6 text-white">
                    <h3 className="text-2xl font-bold mb-2 flex items-center gap-2">
                      <AlertTriangle className="w-6 h-6" />
                      Inconsistências Encontradas
                    </h3>
                    <p className="text-lg">Funcionário: {resultado.user.name}</p>
                    <p className="text-amber-100">
                      Período: {nomesMeses[parseInt(inconsistencyMonth)]} de {inconsistencyYear}
                    </p>
                  </div>

                  <div className="p-6">
                    {(() => {
                      const msgWpp = gerarMensagemWhatsapp(inconsistencyUser);
                      if (!msgWpp) return null;
                      return (
                        <div className="mb-4 bg-green-50 border border-green-200 rounded-lg p-3">
                          <p className="text-xs text-green-800 mb-2">
                            Mensagem para {resultado.user.name} com {msgWpp.total} {msgWpp.total === 1 ? 'pendência' : 'pendências'} (últimos 3 meses), cada uma com link direto para corrigir.
                          </p>
                          <div className="flex gap-2">
                            <button
                              onClick={() => copiarMensagemWhatsapp(inconsistencyUser)}
                              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-white border border-green-300 text-green-800 text-xs font-semibold rounded-lg hover:bg-green-100 transition-colors"
                            >
                              {mensagemCopiada ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                              {mensagemCopiada ? 'Copiado!' : 'Copiar mensagem'}
                            </button>
                            <button
                              onClick={() => abrirMensagemNoWhatsapp(inconsistencyUser)}
                              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-green-600 text-white text-xs font-semibold rounded-lg hover:bg-green-700 transition-colors"
                            >
                              <MessageCircle className="w-4 h-4" />
                              Abrir no WhatsApp
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                    {resultado.inconsistencias.length === 0 ? (
                      <p className="text-center text-gray-500 py-8">
                        ✅ Nenhuma inconsistência encontrada neste período.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {resultado.inconsistencias.map((inc) => {
                          const correcaoPendente = correcoesPendentes.find(c => c.userId === inconsistencyUser && c.date === inc.date && c.status === 'pendente');
                          return (
                          <div key={inc.date} className="border border-amber-200 bg-amber-50 rounded-lg p-4">
                            <div className="flex items-center justify-between mb-2">
                              <h4 className="font-semibold text-gray-900">
                                {formatDate(inc.date)} — {inc.diaSemana.nome}
                              </h4>
                              {!correcaoPendente && (
                                <button
                                  onClick={() => openResolveModal(inc, inconsistencyUser)}
                                  className="px-3 py-1.5 bg-indigo-600 text-white text-xs font-semibold rounded-lg hover:bg-indigo-700 transition-colors flex-shrink-0"
                                >
                                  Corrigir
                                </button>
                              )}
                            </div>
                            <p className="text-sm text-amber-800 mb-2">{inc.motivo}</p>
                            <div className="flex flex-wrap gap-3 text-xs text-gray-600 font-mono">
                              <span>Entrada: {formatHoraCurta(inc.entrada)}</span>
                              <span>Início intervalo: {formatHoraCurta(inc.inicioIntervalo)}</span>
                              <span>Fim intervalo: {formatHoraCurta(inc.fimIntervalo)}</span>
                              <span>Saída: {formatHoraCurta(inc.saida)}</span>
                            </div>

                            {correcaoPendente && (
                              <div className="mt-3 bg-indigo-50 border border-indigo-200 rounded-lg p-3">
                                <div className="flex items-center gap-1.5 text-indigo-700 text-xs font-semibold mb-2">
                                  <Hourglass className="w-3.5 h-3.5" />
                                  Correção enviada pelo funcionário — aguardando aprovação
                                </div>
                                <div className="flex flex-wrap gap-3 text-xs text-gray-600 font-mono mb-2">
                                  <span>Entrada: {formatHoraCurta(correcaoPendente.entrada)}</span>
                                  <span>Início intervalo: {formatHoraCurta(correcaoPendente.inicioIntervalo)}</span>
                                  <span>Fim intervalo: {formatHoraCurta(correcaoPendente.fimIntervalo)}</span>
                                  <span>Saída: {formatHoraCurta(correcaoPendente.saida)}</span>
                                </div>
                                <p className="text-xs text-gray-600 mb-3"><strong>Justificativa:</strong> {correcaoPendente.justification}</p>
                                <div className="flex gap-2">
                                  <button
                                    onClick={() => { setRejectingCorrecao(correcaoPendente); setRejectMotivo(''); }}
                                    disabled={approvingCorrecaoId === correcaoPendente.id}
                                    className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-white border border-red-200 text-red-600 text-xs font-semibold rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
                                  >
                                    <XCircle className="w-4 h-4" />
                                    Rejeitar
                                  </button>
                                  <button
                                    onClick={() => handleApproveCorrecao(correcaoPendente)}
                                    disabled={approvingCorrecaoId === correcaoPendente.id}
                                    className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-emerald-600 text-white text-xs font-semibold rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50"
                                  >
                                    <CheckCircle2 className="w-4 h-4" />
                                    {approvingCorrecaoId === correcaoPendente.id ? 'Aprovando...' : 'Aprovar'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* Tela de Férias */}
        {activeView === 'vacations' && currentUser?.profile === 'admin' && (
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-2xl font-bold text-gray-900">Férias</h2>
              <button
                onClick={() => setShowVacationForm(true)}
                className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium"
              >
                <Plus className="w-5 h-5" />
                Novo
              </button>
            </div>

            <div className="relative mb-3">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={vacationSearchQuery}
                onChange={(e) => setVacationSearchQuery(e.target.value)}
                placeholder="Buscar por funcionário..."
                className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 mb-4">
              {[
                { value: 'todas', label: 'Todas' },
                { value: 'andamento', label: '🟢 Em andamento' },
                { value: 'agendada', label: '🔵 Agendadas' },
                { value: 'concluida', label: '⚪ Concluídas' },
              ].map(opt => (
                <button
                  key={opt.value}
                  onClick={() => setVacationStatusFilter(opt.value)}
                  className={`px-3 py-2 rounded-lg text-sm font-medium text-center transition-colors ${
                    vacationStatusFilter === opt.value
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="space-y-2">
              {vacations
                .filter(v => (v.userName || '').toLowerCase().includes(vacationSearchQuery.toLowerCase()))
                .filter(v => vacationStatusFilter === 'todas' || getVacationStatus(v) === vacationStatusFilter)
                .sort((a, b) => b.startDate.localeCompare(a.startDate))
                .map(vacation => {
                  const qtdDias = Math.round((new Date(vacation.endDate) - new Date(vacation.startDate)) / 86400000) + 1;
                  const status = getVacationStatus(vacation);
                  const statusInfo = {
                    andamento: { label: 'Em andamento', className: 'bg-green-100 text-green-700' },
                    agendada: { label: 'Agendada', className: 'bg-blue-100 text-blue-700' },
                    concluida: { label: 'Concluída', className: 'bg-gray-100 text-gray-600' },
                  }[status];

                  return (
                    <div key={vacation.id} className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 flex items-center gap-3 relative">
                      <div className="w-11 h-11 rounded-full bg-teal-500 flex items-center justify-center text-white font-semibold flex-shrink-0">
                        {(vacation.userName || '?').trim().charAt(0).toUpperCase()}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-gray-900 truncate">{vacation.userName}</p>
                        <p className="text-sm text-gray-500">
                          {formatDate(vacation.startDate)} — {formatDate(vacation.endDate)}
                          <span className="text-gray-400"> · {qtdDias} {qtdDias === 1 ? 'dia' : 'dias'}</span>
                        </p>
                        <span className={`inline-flex mt-1 px-2 py-0.5 rounded-full text-xs font-semibold ${statusInfo.className}`}>
                          {statusInfo.label}
                        </span>
                      </div>

                      <button
                        onClick={() => setVacationMenuOpenId(vacationMenuOpenId === vacation.id ? null : vacation.id)}
                        className="p-2.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors flex-shrink-0"
                        title="Mais opções"
                      >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                          <circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none" />
                          <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                          <circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none" />
                        </svg>
                      </button>

                      {vacationMenuOpenId === vacation.id && (
                        <>
                          <div className="fixed inset-0 z-30" onClick={() => setVacationMenuOpenId(null)}></div>
                          <div className="absolute right-4 top-14 bg-white rounded-xl shadow-xl border border-gray-100 py-1.5 w-44 z-40">
                            <button
                              onClick={() => { handleEditVacationClick(vacation); setVacationMenuOpenId(null); }}
                              className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                            >
                              <Edit2 className="w-4 h-4 text-blue-600" />
                              Editar
                            </button>
                            <div className="border-t border-gray-100 my-1"></div>
                            <button
                              onClick={() => { setVacationMenuOpenId(null); handleDeleteVacation(vacation); }}
                              className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                              Excluir
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}

              {vacations
                .filter(v => (v.userName || '').toLowerCase().includes(vacationSearchQuery.toLowerCase()))
                .filter(v => vacationStatusFilter === 'todas' || getVacationStatus(v) === vacationStatusFilter)
                .length === 0 && (
                <div className="bg-white rounded-xl shadow-sm p-8 text-center text-gray-500">
                  {vacations.length === 0 ? 'Nenhum período de férias registrado' : 'Nenhum resultado para esse filtro'}
                </div>
              )}
            </div>

            {/* Modal de cadastro/edição de férias */}
            {showVacationForm && (
              <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
                <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[90vh] overflow-y-auto">
                  <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
                    <h3 className="text-lg font-bold text-gray-900">
                      {editingVacationId ? 'Editar período de férias' : 'Registrar novas férias'}
                    </h3>
                    <button onClick={resetVacationForm} className="p-1 text-gray-400 hover:text-gray-600">
                      <X className="w-6 h-6" />
                    </button>
                  </div>

                  <div className="p-5 space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Funcionário</label>
                      {editingVacationId ? (
                        <div className="w-full px-3 py-2 border border-gray-200 rounded-lg bg-gray-50 text-gray-600">
                          {users.find(u => u.id === vacationUserId)?.name || '—'}
                          <span className="block text-xs text-gray-400 mt-0.5">
                            Para trocar o funcionário, exclua este período e registre um novo.
                          </span>
                        </div>
                      ) : (
                        <select
                          value={vacationUserId}
                          onChange={(e) => setVacationUserId(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="">Selecione...</option>
                          {users.filter(u => u.profile === 'employee').map(user => (
                            <option key={user.id} value={user.id}>{user.name}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Início</label>
                        <input
                          type="date"
                          value={vacationStart}
                          onChange={(e) => setVacationStart(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Fim</label>
                        <input
                          type="date"
                          value={vacationEnd}
                          onChange={(e) => setVacationEnd(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    {vacationError && (
                      <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">
                        {vacationError}
                      </div>
                    )}

                    <div className="flex gap-3 pt-2">
                      <button
                        onClick={resetVacationForm}
                        className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                      >
                        Cancelar
                      </button>
                      <button
                        onClick={handleSaveVacation}
                        disabled={vacationSaving}
                        className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50"
                      >
                        {vacationSaving ? 'Salvando...' : editingVacationId ? 'Salvar alterações' : 'Registrar férias'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tela de Alertas de Horas Extras */}
        {activeView === 'alerts' && currentUser?.profile === 'admin' && (() => {
          const alertasComStatus = getAlertsWithStatus();
          const labelTipo = { diario: 'Diário', semanal: 'Semanal', mensal: 'Mensal' };
          return (
            <div>
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-2xl font-bold text-gray-900">Alertas de Horas Extras</h2>
                <button
                  onClick={() => setShowAlertForm(true)}
                  className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium"
                >
                  <Plus className="w-5 h-5" />
                  Novo
                </button>
              </div>

              <div className="space-y-2">
                {alertasComStatus.map(alert => (
                  <div
                    key={alert.id}
                    className={`bg-white rounded-xl shadow-sm border p-4 flex items-center gap-3 ${
                      alert.disparado ? 'border-red-200' : 'border-gray-100'
                    }`}
                  >
                    <div className={`w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 ${
                      alert.disparado ? 'bg-red-100' : 'bg-gray-100'
                    }`}>
                      <AlertTriangle className={`w-5 h-5 ${alert.disparado ? 'text-red-500' : 'text-gray-400'}`} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-gray-900 truncate">{alert.userName}</p>
                      <p className="text-sm text-gray-500">
                        {labelTipo[alert.type]} · limite {formatHoras(alert.thresholdHours)}
                      </p>
                      <p className={`text-sm font-semibold mt-0.5 ${alert.disparado ? 'text-red-600' : 'text-gray-400'}`}>
                        {alert.disparado ? '⚠️ ' : ''}{formatHoras(alert.horasAtuais)} acumuladas
                      </p>
                    </div>
                    <button
                      onClick={() => setConfirmDeleteAlert(alert)}
                      className="p-2.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors flex-shrink-0"
                      title="Excluir alerta"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  </div>
                ))}

                {alertasComStatus.length === 0 && (
                  <div className="bg-white rounded-xl shadow-sm p-8 text-center text-gray-500">
                    Nenhum alerta configurado
                  </div>
                )}
              </div>

              {/* Modal de novo alerta */}
              {showAlertForm && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
                  <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[90vh] overflow-y-auto">
                    <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
                      <h3 className="text-lg font-bold text-gray-900">Novo alerta de horas extras</h3>
                      <button onClick={resetAlertForm} className="p-1 text-gray-400 hover:text-gray-600">
                        <X className="w-6 h-6" />
                      </button>
                    </div>
                    <div className="p-5 space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Funcionário</label>
                        <select
                          value={alertUserId}
                          onChange={(e) => setAlertUserId(e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="">Selecione...</option>
                          {users.filter(u => u.profile === 'employee').map(user => (
                            <option key={user.id} value={user.id}>{user.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Frequência</label>
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { value: 'diario', label: 'Diário' },
                            { value: 'semanal', label: 'Semanal' },
                            { value: 'mensal', label: 'Mensal' },
                          ].map(opt => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setAlertType(opt.value)}
                              className={`py-2 rounded-lg text-sm font-medium border transition-colors ${
                                alertType === opt.value
                                  ? 'bg-indigo-600 text-white border-indigo-600'
                                  : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          A partir de quantas horas extras avisar
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          value={alertThreshold}
                          onChange={(e) => setAlertThreshold(e.target.value)}
                          placeholder="Ex: 2"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        />
                      </div>

                      {alertError && (
                        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">
                          {alertError}
                        </div>
                      )}

                      <div className="flex gap-3 pt-2">
                        <button
                          onClick={resetAlertForm}
                          className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={handleSaveAlert}
                          disabled={alertSaving}
                          className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50"
                        >
                          {alertSaving ? 'Salvando...' : 'Criar alerta'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Modal de confirmação de exclusão */}
              {confirmDeleteAlert && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
                  <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
                    <div className="p-6 text-center">
                      <div className="w-14 h-14 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Trash2 className="w-7 h-7 text-red-600" />
                      </div>
                      <h3 className="text-lg font-bold text-gray-900 mb-2">Excluir alerta?</h3>
                      <p className="text-gray-500 text-sm mb-6">
                        Alerta {labelTipo[confirmDeleteAlert.type]} de <strong>{confirmDeleteAlert.userName}</strong> (limite {formatHoras(confirmDeleteAlert.thresholdHours)})
                      </p>
                      <div className="flex gap-3">
                        <button
                          onClick={() => setConfirmDeleteAlert(null)}
                          className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={handleDeleteAlert}
                          className="flex-1 bg-red-600 text-white py-3 rounded-lg font-bold hover:bg-red-700 transition-all"
                        >
                          Excluir
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* Tela de Avisos de inconsistência por e-mail (admin) */}
        {activeView === 'inconsistencyAlerts' && currentUser?.profile === 'admin' && (() => {
          const monitorados = inconsistencyAlerts.map(a => {
            const atuais = contarInconsistenciasRecentes(a.userId);
            return { ...a, atuais, atingido: atuais >= a.threshold };
          });
          const jaConfigurados = new Set(inconsistencyAlerts.map(a => a.userId));
          const funcionariosDisponiveis = users.filter(u => u.profile === 'employee' && !jaConfigurados.has(u.id));
          return (
            <div>
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-2xl font-bold text-gray-900">Avisos por E-mail</h2>
                <button
                  onClick={openNewInconsAlert}
                  disabled={funcionariosDisponiveis.length === 0}
                  className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors font-medium disabled:opacity-50"
                >
                  <Plus className="w-5 h-5" />
                  Novo
                </button>
              </div>

              <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 mb-4 text-sm text-indigo-900">
                <div className="flex items-start gap-2">
                  <Mail className="w-5 h-5 flex-shrink-0 mt-0.5 text-indigo-500" />
                  <p>
                    Todo dia, por volta das 18h, o sistema confere as inconsistências dos últimos 3 meses e envia um e-mail
                    para <strong>{currentUser.email}</strong> (seu e-mail de login) com os detalhes dos funcionários abaixo
                    que atingirem o limite. Enquanto o limite continuar atingido, o aviso se repete todo dia.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {monitorados.map(alerta => (
                  <div
                    key={alerta.id}
                    className={`bg-white rounded-xl shadow-sm border p-4 flex items-center gap-3 ${
                      alerta.atingido ? 'border-red-200' : 'border-gray-100'
                    }`}
                  >
                    <button
                      onClick={() => openEditInconsAlert(alerta)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left"
                    >
                      <div className={`w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 ${
                        alerta.atingido ? 'bg-red-100' : 'bg-gray-100'
                      }`}>
                        <Mail className={`w-5 h-5 ${alerta.atingido ? 'text-red-500' : 'text-gray-400'}`} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-gray-900 truncate">{alerta.userName}</p>
                        <p className="text-sm text-gray-500">
                          Avisar a partir de {alerta.threshold} {alerta.threshold === 1 ? 'inconsistência' : 'inconsistências'}
                        </p>
                        <p className={`text-sm font-semibold mt-0.5 ${alerta.atingido ? 'text-red-600' : 'text-gray-400'}`}>
                          {alerta.atingido ? '⚠️ ' : ''}{alerta.atuais} em aberto{alerta.atingido ? ' — aviso será enviado' : ''}
                        </p>
                      </div>
                    </button>
                    <button
                      onClick={() => setConfirmDeleteInconsAlert(alerta)}
                      className="p-2.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors flex-shrink-0"
                      title="Excluir aviso"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  </div>
                ))}

                {monitorados.length === 0 && (
                  <div className="bg-white rounded-xl shadow-sm p-8 text-center text-gray-500">
                    Nenhum funcionário monitorado. Toque em "Novo" para escolher quem você quer acompanhar.
                  </div>
                )}
              </div>

              {/* Modal de novo aviso / edição */}
              {showInconsAlertForm && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
                  <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-md max-h-[90vh] overflow-y-auto">
                    <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
                      <h3 className="text-lg font-bold text-gray-900">
                        {inconsAlertEditing ? 'Editar aviso' : 'Novo aviso por e-mail'}
                      </h3>
                      <button onClick={resetInconsAlertForm} className="p-1 text-gray-400 hover:text-gray-600">
                        <X className="w-6 h-6" />
                      </button>
                    </div>
                    <div className="p-5 space-y-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Funcionário</label>
                        <select
                          value={inconsAlertUserId}
                          onChange={(e) => setInconsAlertUserId(e.target.value)}
                          disabled={!!inconsAlertEditing}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none disabled:bg-gray-100 disabled:text-gray-500"
                        >
                          <option value="">Selecione...</option>
                          {(inconsAlertEditing ? users.filter(u => u.id === inconsAlertEditing.userId) : funcionariosDisponiveis).map(user => (
                            <option key={user.id} value={user.id}>{user.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">
                          Número de inconsistências para disparar o e-mail
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          step="1"
                          min="1"
                          value={inconsAlertThreshold}
                          onChange={(e) => setInconsAlertThreshold(e.target.value)}
                          placeholder="Ex: 3"
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none"
                        />
                        <p className="text-xs text-gray-400 mt-1">
                          O e-mail é enviado quando o funcionário tiver esse número (ou mais) de inconsistências em aberto.
                        </p>
                      </div>

                      {inconsAlertError && (
                        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">
                          {inconsAlertError}
                        </div>
                      )}

                      <div className="flex gap-3 pt-2">
                        <button
                          onClick={resetInconsAlertForm}
                          className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={handleSaveInconsAlert}
                          disabled={inconsAlertSaving}
                          className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50"
                        >
                          {inconsAlertSaving ? 'Salvando...' : 'Salvar'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Modal de confirmação de exclusão */}
              {confirmDeleteInconsAlert && (
                <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
                  <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
                    <div className="p-6 text-center">
                      <div className="w-14 h-14 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                        <Trash2 className="w-7 h-7 text-red-600" />
                      </div>
                      <h3 className="text-lg font-bold text-gray-900 mb-2">Parar de avisar?</h3>
                      <p className="text-gray-500 text-sm mb-6">
                        Você deixará de receber e-mails sobre as inconsistências de <strong>{confirmDeleteInconsAlert.userName}</strong>.
                      </p>
                      <div className="flex gap-3">
                        <button
                          onClick={() => setConfirmDeleteInconsAlert(null)}
                          className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                        >
                          Cancelar
                        </button>
                        <button
                          onClick={handleDeleteInconsAlert}
                          className="flex-1 bg-red-600 text-white py-3 rounded-lg font-bold hover:bg-red-700 transition-all"
                        >
                          Excluir
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

      </main>

      {/* Barra de navegação inferior (admin) */}
      {currentUser?.profile === 'admin' && (
        <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 z-40 pb-[env(safe-area-inset-bottom)]">
          <div className="max-w-7xl mx-auto grid grid-cols-5">
            {[
              { view: 'home', label: 'Início', Icon: Home },
              { view: 'users', label: 'Usuários', Icon: Users },
              { view: 'report', label: 'Relatórios', Icon: FileText },
              { view: 'inconsistencies', label: 'Inconsist.', Icon: AlertTriangle },
              { view: 'vacations', label: 'Férias', Icon: Palmtree },
            ].map(({ view, label, Icon }) => (
              <button
                key={view}
                onClick={() => {
                  if (view === 'inconsistencies') {
                    const afetados = getFuncionariosComInconsistenciaRecente();
                    if (afetados.length === 1) {
                      setInconsistencyUser(afetados[0].userId);
                      setInconsistencyMonth(afetados[0].meses[0].mes);
                      setInconsistencyYear(afetados[0].meses[0].ano);
                    } else {
                      setInconsistencyUser('');
                    }
                  }
                  setActiveView(view);
                }}
                className={`flex flex-col items-center justify-center gap-0.5 py-2 transition-colors ${
                  activeView === view ? 'text-indigo-600' : 'text-gray-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-medium leading-none">{label}</span>
              </button>
            ))}
          </div>
        </nav>
      )}

      {/* Barra de navegação inferior (funcionário) */}
      {currentUser?.profile === 'employee' && (() => {
        const pendenciasCount = getMinhasPendenciasCount();
        const espelhosParaAceitar = getMesesEspelhoParaAceitar();
        return (
        <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 z-40 pb-[env(safe-area-inset-bottom)]">
          <div className="max-w-7xl mx-auto grid grid-cols-3">
            {[
              { view: 'clock', label: 'Registrar Ponto', Icon: Clock },
              { view: 'myreport', label: 'Meu Espelho', Icon: FileText, badge: espelhosParaAceitar.length },
              { view: 'mypendencias', label: 'Pendências', Icon: ClipboardList, badge: pendenciasCount },
            ].map(({ view, label, Icon, badge }) => (
              <button
                key={view}
                onClick={() => {
                  if (view === 'myreport' && espelhosParaAceitar.length > 0) {
                    setMyReportMonth(espelhosParaAceitar[0].mes);
                    setMyReportYear(espelhosParaAceitar[0].ano);
                  }
                  setActiveView(view);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 py-2 transition-colors ${
                  activeView === view ? 'text-indigo-600' : 'text-gray-400'
                }`}
              >
                <span className="relative">
                  <Icon className="w-5 h-5" />
                  {!!badge && (
                    <span className="absolute -top-1.5 -right-2 bg-red-500 text-white text-[9px] font-bold leading-none rounded-full w-4 h-4 flex items-center justify-center">
                      {badge > 9 ? '9+' : badge}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-medium leading-none">{label}</span>
              </button>
            ))}
          </div>
        </nav>
        );
      })()}

      {/* Modal de confirmação de reset de senha */}
      {confirmResetPasswordUser && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
            <div className="p-6 text-center">
              <div className="w-14 h-14 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <Wrench className="w-7 h-7 text-amber-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">Resetar senha?</h3>
              <p className="text-gray-500 text-sm mb-6">
                A senha de <strong>{confirmResetPasswordUser.name}</strong> volta para o padrão <strong>123456</strong>.
                A pessoa vai precisar criar uma nova senha no próximo login.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setConfirmResetPasswordUser(null)}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleResetPassword}
                  disabled={resettingPassword}
                  className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50"
                >
                  {resettingPassword ? 'Resetando...' : 'Confirmar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de ajuste/resolução de ponto */}
      {resolveModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
              <h3 className="text-lg font-bold text-gray-900">
                Ajustar {formatDate(resolveDate)}
              </h3>
              <button onClick={closeResolveModal} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {resolveOriginalDia && (
                <div className="bg-gray-50 rounded-lg px-3 py-2.5 text-xs text-gray-500">
                  <strong className="text-gray-600">Atualmente: </strong>
                  {resolveOriginalDia.isHoliday
                    ? 'Feriado registrado'
                    : resolveOriginalDia.isVacation
                      ? 'Período de férias'
                      : resolveOriginalDia.status === 'sem-registro'
                        ? 'Nenhuma marcação registrada'
                        : resolveOriginalDia.status === 'incompleto'
                          ? 'Marcação incompleta (falta horário)'
                          : `Entrada ${formatHoraCurta(resolveOriginalDia.entrada)}, Saída ${formatHoraCurta(resolveOriginalDia.saida)} · ${formatHoras(resolveOriginalDia.horasTrabalhadas)} trabalhadas`}
                  {resolveOriginalDia.temAtestado && ` · Atestado de ${resolveOriginalDia.atestadoHoras}h`}
                  {resolveOriginalDia.temAbono && ` · Abono de ${resolveOriginalDia.abonoHoras}h`}
                </div>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => { setResolveEhFeriado(!resolveEhFeriado); setResolveTemAtestado(false); setResolveTemAbono(false); }}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-sm font-medium border transition-colors ${
                    resolveEhFeriado
                      ? 'bg-amber-500 text-white border-amber-500'
                      : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <PartyPopper className="w-4 h-4" />
                  Feriado
                </button>
                <button
                  type="button"
                  disabled={resolveEhFeriado}
                  onClick={() => setResolveTemAtestado(!resolveTemAtestado)}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-sm font-medium border transition-colors disabled:opacity-30 ${
                    resolveTemAtestado
                      ? 'bg-rose-500 text-white border-rose-500'
                      : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <Stethoscope className="w-4 h-4" />
                  Atestado
                </button>
                <button
                  type="button"
                  disabled={resolveEhFeriado}
                  onClick={() => setResolveTemAbono(!resolveTemAbono)}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-sm font-medium border transition-colors disabled:opacity-30 ${
                    resolveTemAbono
                      ? 'bg-emerald-500 text-white border-emerald-500'
                      : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                  }`}
                >
                  <HandCoins className="w-4 h-4" />
                  Abono
                </button>
              </div>

              {resolveEhFeriado ? (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-sm text-amber-800">
                  Marcar este dia como feriado remove qualquer lançamento deste funcionário na data e impede que ela volte a aparecer como inconsistência.
                </div>
              ) : (
                <>
                  {resolveTemAtestado && (
                    <div className="bg-rose-50 border border-rose-200 rounded-lg p-3">
                      <label className="block text-sm font-medium text-rose-800 mb-1">Quantidade de horas do atestado</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0.5"
                        max="24"
                        value={resolveAtestadoHoras}
                        onChange={(e) => setResolveAtestadoHoras(e.target.value)}
                        placeholder="Ex: 4"
                        className="w-full px-3 py-2 border border-rose-200 rounded-lg focus:border-rose-400 focus:outline-none bg-white"
                      />
                      <p className="text-xs text-rose-600 mt-1">
                        Com atestado, a hora extra do dia nunca fica negativa. Com {JORNADA_DIARIA_HORAS}h de atestado, entrada/saída ficam opcionais.
                      </p>
                    </div>
                  )}

                  {resolveTemAbono && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                      <label className="block text-sm font-medium text-emerald-800 mb-1">Quantidade de horas abonadas</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0.5"
                        max="24"
                        value={resolveAbonoHoras}
                        onChange={(e) => setResolveAbonoHoras(e.target.value)}
                        placeholder="Ex: 2"
                        className="w-full px-3 py-2 border border-emerald-200 rounded-lg focus:border-emerald-400 focus:outline-none bg-white"
                      />
                      <p className="text-xs text-emerald-600 mt-1">
                        O abono não soma ao total de horas trabalhadas — ele só evita que a falta do dia gere hora extra negativa (até o limite da própria falta). Com {JORNADA_DIARIA_HORAS}h de abono, entrada/saída ficam opcionais.
                      </p>
                    </div>
                  )}

                  {/* Linha do tempo do dia, na ordem cronológica: Entrada → Início → Fim → Saída */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                      <span className="w-2 h-2 rounded-full bg-green-500 flex-shrink-0"></span>
                      <label className="flex-1 text-sm font-medium text-gray-700">Entrada</label>
                      <div className="relative">
                        <input
                          type="time"
                          value={resolveEntrada}
                          onChange={(e) => setResolveEntrada(e.target.value)}
                          className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                        />
                        {resolveEntrada && (
                          <button
                            type="button"
                            onClick={() => setResolveEntrada('')}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            aria-label="Limpar horário de entrada"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                      <span className="w-2 h-2 rounded-full bg-gray-300 flex-shrink-0"></span>
                      <label className="flex-1 text-sm font-medium text-gray-700">Início intervalo</label>
                      <div className="relative">
                        <input
                          type="time"
                          value={resolveInicioIntervalo}
                          onChange={(e) => setResolveInicioIntervalo(e.target.value)}
                          className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                        />
                        {resolveInicioIntervalo && (
                          <button
                            type="button"
                            onClick={() => setResolveInicioIntervalo('')}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            aria-label="Limpar horário de início do intervalo"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                      <span className="w-2 h-2 rounded-full bg-gray-300 flex-shrink-0"></span>
                      <label className="flex-1 text-sm font-medium text-gray-700">Fim intervalo</label>
                      <div className="relative">
                        <input
                          type="time"
                          value={resolveFimIntervalo}
                          onChange={(e) => setResolveFimIntervalo(e.target.value)}
                          className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                        />
                        {resolveFimIntervalo && (
                          <button
                            type="button"
                            onClick={() => setResolveFimIntervalo('')}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            aria-label="Limpar horário de fim do intervalo"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                      <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0"></span>
                      <label className="flex-1 text-sm font-medium text-gray-700">Saída</label>
                      <div className="relative">
                        <input
                          type="time"
                          value={resolveSaida}
                          onChange={(e) => setResolveSaida(e.target.value)}
                          className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                        />
                        {resolveSaida && (
                          <button
                            type="button"
                            onClick={() => setResolveSaida('')}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            aria-label="Limpar horário de saída"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  <p className="text-xs text-gray-400">
                    Entrada e Saída são obrigatórios{resolveTemAtestado || resolveTemAbono ? ` (exceto com ${JORNADA_DIARIA_HORAS}h de ${resolveTemAtestado ? 'atestado' : 'abono'})` : ''}. Intervalo é opcional, mas se preencher um lado, precisa preencher o outro.
                  </p>
                </>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Justificativa *</label>
                <textarea
                  value={resolveJustificativa}
                  onChange={(e) => setResolveJustificativa(e.target.value)}
                  placeholder={resolveEhFeriado ? 'Ex: Feriado municipal' : 'Explique o motivo deste ajuste'}
                  rows={2}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none resize-none"
                />
              </div>

              {resolveError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">
                  {resolveError}
                </div>
              )}

              <div className="flex gap-3">
                <button
                  onClick={closeResolveModal}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleSaveAjuste}
                  disabled={resolveSaving}
                  className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50"
                >
                  {resolveSaving ? 'Salvando...' : resolveEhFeriado ? 'Confirmar feriado' : 'Salvar correção'}
                </button>
              </div>
              {!resolveEhFeriado && (
                <p className="text-xs text-gray-400 text-center">
                  Isso substitui todos os lançamentos deste dia e marca como ajuste manual.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmação de exclusão dos lançamentos de um dia */}
      {confirmDeleteDia && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
            <div className="p-6 text-center">
              <div className="w-14 h-14 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <Trash2 className="w-7 h-7 text-red-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2">Excluir lançamentos do dia?</h3>
              <p className="text-gray-500 text-sm mb-6">
                Todas as marcações de <strong>{confirmDeleteDia.userName}</strong> em <strong>{confirmDeleteDia.dateLabel}</strong> serão apagadas. Essa ação não pode ser desfeita.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setConfirmDeleteDia(null)}
                  disabled={deletingDia}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleDeleteDayRecords}
                  disabled={deletingDia}
                  className="flex-1 bg-red-600 text-white py-3 rounded-lg font-bold hover:bg-red-700 transition-all disabled:opacity-50"
                >
                  {deletingDia ? 'Excluindo...' : 'Excluir'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de rejeição de correção enviada pelo funcionário (admin) */}
      {rejectingCorrecao && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
            <div className="p-6">
              <div className="w-14 h-14 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <XCircle className="w-7 h-7 text-red-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2 text-center">Rejeitar correção</h3>
              <p className="text-gray-500 text-sm mb-4 text-center">
                Explique ao funcionário por que a correção de <strong>{formatDate(rejectingCorrecao.date)}</strong> foi rejeitada. Ele poderá reenviar corrigida.
              </p>
              <textarea
                value={rejectMotivo}
                onChange={(e) => setRejectMotivo(e.target.value)}
                placeholder="Ex: Horário de saída não confere com o crachá da portaria"
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none resize-none mb-4"
              />
              <div className="flex gap-3">
                <button
                  onClick={() => { setRejectingCorrecao(null); setRejectMotivo(''); }}
                  disabled={rejectSaving}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleConfirmRejectCorrecao}
                  disabled={rejectSaving || !rejectMotivo.trim()}
                  className="flex-1 bg-red-600 text-white py-3 rounded-lg font-bold hover:bg-red-700 transition-all disabled:opacity-50"
                >
                  {rejectSaving ? 'Rejeitando...' : 'Rejeitar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal do funcionário para propor correção de horários de um dia inconsistente */}
      {linkCorrecao && currentUser && !showLogin && (
        <div className="fixed inset-0 z-[60] bg-white flex flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="w-10 h-10 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin" />
          <p className="text-gray-700 font-medium">Abrindo a correção do dia {linkCorrecao.split('-').reverse().slice(0, 2).join('/')}…</p>
        </div>
      )}

      {myCorrectionModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
              <h3 className="text-lg font-bold text-gray-900">
                Corrigir {formatDate(myCorrectionDate)}
              </h3>
              <button onClick={closeMyCorrectionModal} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {myCorrectionExistente?.status === 'rejeitado' && myCorrectionExistente.rejectionReason && (
                <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 text-xs text-red-700">
                  <strong>Correção anterior rejeitada: </strong>{myCorrectionExistente.rejectionReason}
                </div>
              )}

              {myCorrectionOriginalDia && (
                <div className="bg-gray-50 rounded-lg px-3 py-2.5 text-xs text-gray-500">
                  <strong className="text-gray-600">Atualmente: </strong>
                  {myCorrectionOriginalDia.motivo}
                </div>
              )}

              <p className="text-xs text-gray-400">
                Sua correção fica pendente até o administrador aprovar. Você pode acompanhar o status na aba Pendências.
              </p>

              <div className="space-y-2">
                <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                  <span className="w-2 h-2 rounded-full bg-green-500 flex-shrink-0"></span>
                  <label className="flex-1 text-sm font-medium text-gray-700">Entrada</label>
                  <div className="relative">
                    <input
                      type="time"
                      value={myCorrectionEntrada}
                      onChange={(e) => setMyCorrectionEntrada(e.target.value)}
                      className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                    />
                    {myCorrectionEntrada && (
                      <button
                        type="button"
                        onClick={() => setMyCorrectionEntrada('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        aria-label="Limpar horário de entrada"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                  <span className="w-2 h-2 rounded-full bg-gray-300 flex-shrink-0"></span>
                  <label className="flex-1 text-sm font-medium text-gray-700">Início intervalo</label>
                  <div className="relative">
                    <input
                      type="time"
                      value={myCorrectionInicioIntervalo}
                      onChange={(e) => setMyCorrectionInicioIntervalo(e.target.value)}
                      className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                    />
                    {myCorrectionInicioIntervalo && (
                      <button
                        type="button"
                        onClick={() => setMyCorrectionInicioIntervalo('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        aria-label="Limpar horário de início do intervalo"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                  <span className="w-2 h-2 rounded-full bg-gray-300 flex-shrink-0"></span>
                  <label className="flex-1 text-sm font-medium text-gray-700">Fim intervalo</label>
                  <div className="relative">
                    <input
                      type="time"
                      value={myCorrectionFimIntervalo}
                      onChange={(e) => setMyCorrectionFimIntervalo(e.target.value)}
                      className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                    />
                    {myCorrectionFimIntervalo && (
                      <button
                        type="button"
                        onClick={() => setMyCorrectionFimIntervalo('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        aria-label="Limpar horário de fim do intervalo"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 bg-gray-50 rounded-lg px-3 py-2">
                  <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0"></span>
                  <label className="flex-1 text-sm font-medium text-gray-700">Saída</label>
                  <div className="relative">
                    <input
                      type="time"
                      value={myCorrectionSaida}
                      onChange={(e) => setMyCorrectionSaida(e.target.value)}
                      className="px-2 py-1.5 pr-7 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none bg-white"
                    />
                    {myCorrectionSaida && (
                      <button
                        type="button"
                        onClick={() => setMyCorrectionSaida('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        aria-label="Limpar horário de saída"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <p className="text-xs text-gray-400">
                Entrada e Saída são obrigatórios. Intervalo é opcional, mas se preencher um lado, precisa preencher o outro.
              </p>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Justificativa *</label>
                <textarea
                  value={myCorrectionJustificativa}
                  onChange={(e) => setMyCorrectionJustificativa(e.target.value)}
                  placeholder="Explique o motivo deste ajuste"
                  rows={2}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none resize-none"
                />
              </div>

              {myCorrectionError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3">
                  {myCorrectionError}
                </div>
              )}

              <div className="flex gap-3">
                <button
                  onClick={closeMyCorrectionModal}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleSubmitMyCorrection}
                  disabled={myCorrectionSaving}
                  className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50"
                >
                  {myCorrectionSaving ? 'Enviando...' : 'Enviar para aprovação'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmação de aceite do espelho do mês (funcionário) */}
      {confirmAcceptEspelho && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
            <div className="p-6">
              <div className="w-14 h-14 bg-emerald-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <ShieldCheck className="w-7 h-7 text-emerald-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2 text-center">Aceitar espelho do mês</h3>
              <p className="text-gray-500 text-sm mb-5 text-center">
                Ao aceitar, você confirma que os horários registrados em <strong>{NOMES_MESES_MODAL[parseInt(myReportMonth)]} de {myReportYear}</strong> estão corretos. O mês fica travado — se precisar de alguma alteração depois, será preciso falar com o administrador.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setConfirmAcceptEspelho(false)}
                  disabled={acceptEspelhoSaving}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleAcceptEspelho}
                  disabled={acceptEspelhoSaving}
                  className="flex-1 bg-gradient-to-r from-emerald-600 to-teal-600 text-white py-3 rounded-lg font-bold hover:from-emerald-700 hover:to-teal-700 transition-all disabled:opacity-50"
                >
                  {acceptEspelhoSaving ? 'Aceitando...' : 'Aceitar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de reabertura de espelho já aceito (admin) */}
      {reopeningEspelho && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm">
            <div className="p-6">
              <div className="w-14 h-14 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <Unlock className="w-7 h-7 text-amber-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-2 text-center">Reabrir mês</h3>
              <p className="text-gray-500 text-sm mb-4 text-center">
                {reopeningEspelho.userName} havia aceitado o espelho de <strong>{NOMES_MESES_MODAL[reopeningEspelho.month]} de {reopeningEspelho.year}</strong>. Explique o motivo da reabertura — isso fica registrado.
              </p>
              <textarea
                value={reopenMotivo}
                onChange={(e) => setReopenMotivo(e.target.value)}
                placeholder="Ex: Faltou lançar um atestado que chegou depois"
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-indigo-500 focus:outline-none resize-none mb-4"
              />
              <div className="flex gap-3">
                <button
                  onClick={() => { setReopeningEspelho(null); setReopenMotivo(''); }}
                  disabled={reopenSaving}
                  className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleConfirmReopenEspelho}
                  disabled={reopenSaving || !reopenMotivo.trim()}
                  className="flex-1 bg-amber-600 text-white py-3 rounded-lg font-bold hover:bg-amber-700 transition-all disabled:opacity-50"
                >
                  {reopenSaving ? 'Reabrindo...' : 'Reabrir mês'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmação de ponto com mapa (somente visualização) */}
      {clockModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
              <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-indigo-600" />
                Confirmar Registro de Ponto
              </h3>
              <button onClick={handleCloseClockModal} className="p-1 text-gray-400 hover:text-gray-600">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="p-5">
              {clockModalStatus === 'ferias' && (
                <div className="py-6 text-center">
                  <Palmtree className="w-14 h-14 text-teal-500 mx-auto mb-4" />
                  <p className="font-semibold text-gray-800 mb-1">Você está de férias</p>
                  <p className="text-gray-500 text-sm mb-4">{clockModalErrorMsg}</p>
                  <button
                    onClick={handleCloseClockModal}
                    className="w-full bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                  >
                    Entendi
                  </button>
                </div>
              )}

              {(clockModalStatus === 'checking-permission' || clockModalStatus === 'loading-location') && (
                <div className="py-12 text-center">
                  <div className="inline-block w-10 h-10 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mb-4"></div>
                  <p className="text-gray-600 font-medium">
                    {clockModalStatus === 'checking-permission' ? 'Verificando permissão de localização...' : 'Obtendo sua localização...'}
                  </p>
                  <p className="text-gray-400 text-sm mt-1">Isso pode levar alguns segundos</p>
                </div>
              )}

              {clockModalStatus === 'permission-denied' && (
                <div className="py-6">
                  <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 mb-4">
                    <div className="flex gap-3">
                      <AlertTriangle className="w-6 h-6 text-amber-600 flex-shrink-0" />
                      <div>
                        <p className="font-semibold text-amber-800">Permissão de localização bloqueada</p>
                        <p className="text-amber-700 text-sm mt-1">
                          O registro de ponto exige acesso à sua localização. Seu navegador ou celular está bloqueando esse acesso.
                        </p>
                      </div>
                    </div>
                  </div>
                  <p className="text-gray-700 text-sm font-medium mb-2">Como permitir:</p>
                  <ul className="text-gray-600 text-sm space-y-1.5 list-disc pl-5 mb-4">
                    <li><strong>iPhone:</strong> Ajustes → Privacidade e Segurança → Serviços de Localização → seu navegador → "Perguntar" ou "Sempre"</li>
                    <li><strong>Android:</strong> Configurações → Apps → seu navegador → Permissões → Localização → Permitir</li>
                    <li>Depois, atualize a página e tente registrar o ponto de novo</li>
                  </ul>
                  <button
                    onClick={handleOpenClockModal}
                    className="w-full bg-indigo-600 text-white py-3 rounded-lg font-semibold hover:bg-indigo-700 transition-colors"
                  >
                    Tentar novamente
                  </button>
                </div>
              )}

              {clockModalStatus === 'error' && (
                <div className="py-6">
                  <div className="bg-red-50 border border-red-200 rounded-lg p-4 mb-4">
                    <p className="font-semibold text-red-700">Não foi possível obter sua localização</p>
                    <p className="text-red-600 text-sm mt-1">{clockModalErrorMsg}</p>
                  </div>
                  <button
                    onClick={handleOpenClockModal}
                    className="w-full bg-indigo-600 text-white py-3 rounded-lg font-semibold hover:bg-indigo-700 transition-colors"
                  >
                    Tentar novamente
                  </button>
                </div>
              )}

              {(clockModalStatus === 'geocoding' || clockModalStatus === 'ready') && clockModalPosition && (
                <div>
                  {isOnline ? (
                    <div className="rounded-xl overflow-hidden border border-gray-200 mb-4" style={{ height: '260px' }}>
                      <MapContainer
                        center={[clockModalPosition.latitude, clockModalPosition.longitude]}
                        zoom={17}
                        style={{ height: '100%', width: '100%' }}
                        dragging={false}
                        zoomControl={false}
                        scrollWheelZoom={false}
                        doubleClickZoom={false}
                        touchZoom={false}
                        attributionControl={false}
                      >
                        <TileLayer
                          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                        />
                        <Marker
                          position={[clockModalPosition.latitude, clockModalPosition.longitude]}
                          icon={marcadorIcon}
                        />
                      </MapContainer>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 mb-4 p-4 text-center" style={{ minHeight: '140px' }}>
                      <p className="text-amber-800 text-sm font-semibold mb-1">📵 Sem conexão</p>
                      <p className="text-amber-700 text-xs mb-3">
                        O mapa não carrega offline, mas sua localização foi capturada normalmente pelo GPS:
                      </p>
                      <p className="text-amber-900 text-xs font-mono bg-white/60 rounded-lg py-2 px-3 inline-block">
                        {clockModalPosition.latitude.toFixed(6)}, {clockModalPosition.longitude.toFixed(6)}
                      </p>
                    </div>
                  )}

                  <div className="bg-gray-50 rounded-lg p-3 mb-4 min-h-[3.5rem] flex items-center">
                    {clockModalStatus === 'geocoding' ? (
                      <p className="text-gray-500 text-sm flex items-center gap-2">
                        <span className="inline-block w-4 h-4 border-2 border-gray-300 border-t-gray-500 rounded-full animate-spin"></span>
                        Identificando endereço...
                      </p>
                    ) : !isOnline ? (
                      <p className="text-amber-700 text-sm">
                        📵 Este ponto será registrado agora no seu aparelho e enviado automaticamente quando a internet voltar.
                      </p>
                    ) : (
                      <p className="text-gray-700 text-sm">
                        📍 {clockModalAddress || 'Endereço não identificado (coordenadas capturadas normalmente)'}
                      </p>
                    )}
                  </div>

                  <p className="text-xs text-gray-400 mb-4 text-center">
                    Esta é a sua localização atual, obtida pelo GPS do dispositivo. Não é possível alterá-la manualmente.
                  </p>

                  <div className="flex gap-3">
                    <button
                      onClick={handleCloseClockModal}
                      className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-lg font-semibold hover:bg-gray-200 transition-colors"
                    >
                      Cancelar
                    </button>
                    <button
                      onClick={handleConfirmClockIn}
                      disabled={clockModalStatus !== 'ready' || isConfirmingClockIn}
                      className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 text-white py-3 rounded-lg font-bold hover:from-indigo-700 hover:to-purple-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isConfirmingClockIn ? 'Registrando...' : 'Confirmar Registro'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ControlePonto;
