import { describe, expect, it } from 'vitest';

import { namesScreenPart, isPlainScreenText, ScreenTexts } from '../crawler/screen-words.js';

describe('what a screen says about itself', () => {
  it.each(['Clientes activos', 'Créditos por oficina', 'Fecha de vencimiento', 'Nuevo cliente', 'Solicitudes (pendientes)', 'Save settings'])(
    'trusts "%s"', text => { expect(isPlainScreenText(text)).toBe(true); });

  it.each(['Juan Pérez', 'PÉREZ JUAN', 'Expediente de Juan Pérez', 'Ana Gómez', 'Cliente: Ana', 'Saldo 12.50', 'Cartera 1.2 millones', 'Cuenta 12-34-56-78-90', 'Saldo $', 'Total ½',
    'Blanca Flores', 'Cruz Reyes', 'Abril Mora', 'Ángel Campos', 'Julio Franco', 'Luz Mercado', 'Rosa Montes', 'Santos León', 'Ana Plaza', 'Ana', 'Morales', 'Ana Morales', 'Rosales', 'Robles', 'Reyes', 'Flores', 'Paz', 'Torres', 'Vargas', 'Cortes', 'Correa', 'Prado', 'Estrada', 'Marcos', 'Clara', 'Pilar Costa', 'Victoria Marín', '██', ''])(
    'does not trust "%s"', text => { expect(isPlainScreenText(text)).toBe(false); });

  it('trusts a whole text of the script files, and not two of their words together', () => {
    const texts = new ScreenTexts();
    texts.learn(`var a={t:"Pol\\u00edticas de la firma",z:'America/Santiago',c:"Santiago",s:"Rosales"};b=\`<h2>Tablero diario de Zafra</h2>\`;x="Folio 1234";/* Rosales Santiago */`);
    for (const text of ['Políticas de la firma', 'políticas  de la FIRMA', 'Tablero diario de Zafra']) expect(texts.has(text)).toBe(true);
    for (const text of ['Santiago Rosales', 'Rosales Santiago', 'Folio 1234', 'America']) expect(texts.has(text)).toBe(false);
  });
});

it('has no common name or surname in the fixed list', () => {
  const names = `Ana María José Juan Luis Carlos Jorge Pedro Rosa Marta Laura Elena Sofía Lucía Carmen Teresa Patricia Gabriela Alejandra Andrea Verónica Silvia Claudia Adriana Diana
    Mónica Martha Leticia Norma Alma Gloria Esperanza Dolores Consuelo Mercedes Pilar Socorro Concepción Asunción Rosario Guadalupe Remedios Luz Paz Nieves Marina Blanca Clara Linda Bella
    Estrella Aurora Alba Sol Cielo Mar Abril Julio Augusto Marco Marcos Lucas Mateo Tomás Santiago Ángel Jesús Salvador Domingo Amado Fidel Justo Severo Próspero Modesto Clemente
    Inocencio Benito Franco Tito Félix Víctor Victoria Dulce Perla Violeta Margarita Azucena Hernández García Martínez López González Pérez Rodríguez Sánchez Ramírez Cruz Flores Gómez
    Morales Vázquez Jiménez Reyes Díaz Dias Torres Gutiérrez Ruiz Mendoza Aguilar Ortiz Castillo Moreno Romero Álvarez Méndez Chávez Rivera Juárez Ramos Domínguez Herrera Medina Castro
    Vargas Guzmán Velázquez Muñoz Rojas Contreras Salazar Luna Ortega Guerrero Estrada Bautista Cortés Soto Alvarado Espinoza Lara Ávila Ríos Cervantes Silva Delgado Vega Márquez
    Sandoval Carrillo León Mejía Solís Rosas Valdez Nava Ibarra Cabrera Santos Campos Mora Mercado Plaza Montes Prado Costa Cano Rico Calvo Bravo Bello Blanco Pardo Rubio Real Duarte
    Valle Valles Lugo Peña Rangel Robles Padilla Navarro Marín Leal Fuentes Casas Mesa Puerto Puente Camacho Barrera Barrios Villa Huerta Olmos Nieto Parra Arias Serrano Correa Durán
    Trejo Rosales Corral Canales Linares Arenas Zamora Toledo Segura Sierra Peralta Pineda Quintero Rey Roldán Zapata Tapia Tello Vera Vidal Zavala Moral Cuesta Conde Caballero Pastor
    Molina Montero Herrero Merino Galindo Gallegos Crespo Cordero Coronado Coronel Cadena Cárdenas Bernal Benítez Bueno Bonilla Banda Báez Arroyo Amaya Acosta Aguirre Abad Alonso Amador
    Anaya Price Grant Day Bill Will Mark May Frank Rose Grace Hope Joy Faith Dean Dale Guy Brown White Black Green Young King Smith`.split(/\s+/);
  expect(names.filter(isPlainScreenText)).toEqual([]);
});

describe('parts of an address that name a section', () => {
  it.each(['simulador', 'buro-de-credito', 'altaClientes', 'pld', 'list', 'reporte-de-pagos'])('%s does', part => { expect(namesScreenPart(part)).toBe(true); });
  it.each(['rosalba-zepeda', 'anabel', 'juan-de-la-rosa', 'rosalbaZepeda', '17', 'cliente-rosalba', 'clienteRosalba', 'rosalba-detalle', 'perfil_de_rosalba', 'credito-17-rosalba'])('%s does not', part => { expect(namesScreenPart(part)).toBe(false); });
});
