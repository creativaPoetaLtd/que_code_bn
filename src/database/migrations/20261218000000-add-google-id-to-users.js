"use strict";

// The Google account ("sub") a user signs in with. Emails can change; this id does not.

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = await queryInterface.describeTable("Users");
    if (!columns.googleId) {
      await queryInterface.addColumn("Users", "googleId", {
        type: Sequelize.STRING,
        allowNull: true,
        unique: true,
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("Users", "googleId");
  },
};
