-- Apply manually only when the new buyer rate is approved. Never touch order history.
INSERT INTO gm_runtime_config
 (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
VALUES ('gpay_reward_rate_pct','1.00','NUMBER','GPAY','FIXED',TRUE,
 'G-PAY 구매확정 적립률(%) · 순상품 실결제금액 · 10원 미만 절사',NOW())
ON CONFLICT (config_key) DO UPDATE SET config_value=EXCLUDED.config_value,updated_at=NOW()
WHERE gm_runtime_config.enabled IS TRUE AND gm_runtime_config.config_value IN ('1.5','1.50','2.5','2.50')
RETURNING config_key,config_value;
