// Monta a mensagem que o admin copia (ou abre direto no WhatsApp) para avisar
// um funcionário das pendências de ponto. Cada pendência corrigível pelo
// funcionário leva um link que abre o app já na tela de correção daquele dia
// (ver o parâmetro ?corrigir=AAAA-MM-DD tratado em App.jsx).
//
// pendencias: [{ date: 'AAAA-MM-DD', diaSemana: 'quinta', motivo: '...', resolvivel: boolean }]
export const montarMensagemWhatsapp = ({ nome, pendencias, appUrl }) => {
  const primeiroNome = String(nome || '').trim().split(/\s+/)[0] || '';
  const total = pendencias.length;
  const linhas = [
    primeiroNome ? `Olá, ${primeiroNome}!` : 'Olá!',
    total === 1
      ? 'Seu ponto tem 1 pendência para ajustar:'
      : `Seu ponto tem ${total} pendências para ajustar:`,
    '',
  ];

  pendencias.forEach((p) => {
    const [, mes, dia] = p.date.split('-');
    linhas.push(`• ${dia}/${mes} (${p.diaSemana}) — ${p.motivo}`);
    if (p.resolvivel) {
      linhas.push(`  Corrigir: ${appUrl}?corrigir=${p.date}`);
    } else {
      linhas.push('  Esse não dá para corrigir pelo app: fale comigo.');
    }
    linhas.push('');
  });

  linhas.push('Obrigado!');
  return linhas.join('\n');
};
