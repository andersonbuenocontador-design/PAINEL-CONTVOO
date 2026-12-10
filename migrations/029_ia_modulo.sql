-- Contvoo AI como módulo vendido por empresa: o escritório liga e desliga para cada empresa (padrão: desligado).
-- Vale para tudo que usa IA no painel: sugestões da conciliação, leitura de documentos e o assistente do cliente.
ALTER TABLE empresas ADD COLUMN ia_ativa boolean NOT NULL DEFAULT false, ADD COLUMN ia_ativada_em timestamptz;
-- ia_uso passa a registrar também a leitura de documentos (para o custo por empresa)
ALTER TABLE ia_uso ADD COLUMN origem text NOT NULL DEFAULT 'conciliacao' CHECK (origem IN ('conciliacao','documento'));
CREATE INDEX ia_uso_emp_idx ON ia_uso (empresa_id, criado_em);
CREATE INDEX assistente_uso_emp_idx ON assistente_uso (empresa_id, criado_em);
